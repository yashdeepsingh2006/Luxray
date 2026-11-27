import { HttpException, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type {
  AgentTaskCancelMessage,
  AgentTaskClientMessage,
  AgentTaskNackMessage,
  AgentTaskOfferMessage,
  AgentTaskPageMessage,
  AgentTaskPauseMessage,
  AgentTaskRenewedMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
  ExplorationTask,
  StreamEnvelope,
  TaskStreamEvent,
} from '@luxray/shared';
import { AgentsWebSocketServer, type AgentLifecycleHandler } from '../../agents/gateway/agents-websocket.server';
import { STREAM_TRANSPORT, type StreamTransport } from '../../streaming/stream-transport';
import {
  ExplorationTasksService,
  type TaskControlEvent,
  type TaskLifecycleEvent,
} from '../services/exploration-tasks.service';

/**
 * Bridges the durable task service and the Kafka transport.
 *
 * Every decision about leases and lifecycle state stays in the service; this
 * class converts accepted changes into stream records and feeds agent reports
 * back into the service. PostgreSQL remains the authority: an offer that
 * arrives twice still fails its acknowledgement unless the lease token matches,
 * and a report from a superseded agent is a domain conflict, not a second write.
 */
@Injectable()
export class AgentTaskDispatcher implements AgentLifecycleHandler, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentTaskDispatcher.name);
  private unsubscribeAssignment: (() => void) | null = null;
  private unsubscribeControl: (() => void) | null = null;
  private unsubscribeLifecycle: (() => void) | null = null;

  constructor(
    private readonly gateway: AgentsWebSocketServer,
    @Inject(STREAM_TRANSPORT) private readonly bridge: StreamTransport,
    private readonly tasks: ExplorationTasksService,
  ) {}

  public async onModuleInit(): Promise<void> {
    // Transport first: an offer produced before the producer connects would be
    // dropped, and a task that nobody was told about is a silent stall.
    await this.bridge.start({
      onReport: (envelope) => this.handleReport(envelope),
      onResult: (envelope) => this.handleResult(envelope),
    });

    this.gateway.setLifecycleHandler(this);
    this.gateway.setTaskHandler((agent, message) => this.handleSocketMessage(agent, message));
    this.unsubscribeAssignment = this.tasks.onAssignment((task) => {
      void this.offer(task).catch((error: unknown) => {
        this.logger.error(
          `Could not offer task ${task.id}: ${(error as Error).message}. ` +
            'The lease is still durable and is replayed on reconnect.',
        );
      });
    });
    this.unsubscribeControl = this.tasks.onControl((event) => {
      void this.sendControl(event).catch((error: unknown) => {
        this.logger.error(`Could not publish control for task ${event.taskId}: ${(error as Error).message}`);
      });
    });
    this.unsubscribeLifecycle = this.tasks.onLifecycle((event) => {
      void this.publishEvent(event).catch((error: unknown) => {
        this.logger.warn(
          `Could not mirror ${event.type} for task ${event.task.id}: ${(error as Error).message}. ` +
            'PostgreSQL still holds the event.',
        );
      });
    });
  }

  public async onModuleDestroy(): Promise<void> {
    this.unsubscribeAssignment?.();
    this.unsubscribeAssignment = null;
    this.unsubscribeControl?.();
    this.unsubscribeControl = null;
    this.unsubscribeLifecycle?.();
    this.unsubscribeLifecycle = null;
    this.gateway.setTaskHandler(null);
    this.gateway.setLifecycleHandler(null);
  }

  public async onAgentConnected(agent: {
    readonly id: string;
    readonly workspaceId: string;
  }): Promise<void> {
    const pending = await this.tasks.listPendingAssignments(agent.workspaceId, agent.id);
    if (pending.length === 0) return;

    this.logger.log(`Replaying ${pending.length} pending task offer(s) to agent ${agent.id}.`);
    for (const task of pending) {
      await this.offer(task);
    }
  }

  public onAgentDisconnected(agentId: string): void {
    // Leases are intentionally left alone: the agent may reconnect and keep
    // executing, and Kafka holds any command it has not consumed yet. The
    // expiry sweep is the only authority that reclaims work.
    this.logger.debug(`Agent ${agentId} disconnected; leases remain until expiry.`);
  }

  /* ---------------------------------------------------------------------- */
  /* Agent to server (reports)                                               */
  /* ---------------------------------------------------------------------- */

  /**
   * Applies one report record from Kafka.
   *
   * A domain rejection is answered with a `task.nack` and then acknowledged to
   * Kafka: redelivering it would produce the same rejection forever and block
   * every report queued behind it. Anything else (a database outage, say) is
   * rethrown so the offset stays uncommitted and the record is retried.
   */
  private async handleReport(envelope: StreamEnvelope<AgentTaskClientMessage>): Promise<void> {
    await this.applyReportSafely(
      { id: envelope.agentId, workspaceId: envelope.workspaceId },
      envelope.payload,
    );
  }

  /**
   * Applies one frame received on an authenticated agent socket.
   *
   * The socket handler has the same authority rules as the Kafka consumer: the
   * authenticated identity, not the frame's `agentId`, decides whose task is
   * touched. Pages are observations; everything else is a lease action.
   */
  public async handleSocketMessage(
    agent: { readonly id: string; readonly workspaceId: string },
    message: AgentTaskClientMessage | AgentTaskPageMessage,
  ): Promise<void> {
    if (message.type === 'task.page') {
      await this.handleAgentPage(agent, message.page);
      return;
    }

    await this.applyReportSafely(agent, message);
  }

  private async applyReportSafely(
    agent: { readonly id: string; readonly workspaceId: string },
    message: AgentTaskClientMessage,
  ): Promise<void> {
    try {
      await this.applyReport(agent, message);
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 0;
      if (status > 0 && status < 500) {
        await this.rejectReport(agent, message, error as HttpException);
        return;
      }
      throw error;
    }
  }

  private async applyReport(
    agent: { readonly id: string; readonly workspaceId: string },
    message: AgentTaskClientMessage,
  ): Promise<void> {
    switch (message.type) {
      case 'task.ack': {
        const task = await this.tasks.acknowledgeTask(
          agent.workspaceId,
          agent.id,
          message.taskId,
          message.leaseId,
        );
        this.logger.log(
          `Agent ${agent.id} acknowledged task ${task.id} (attempt ${task.attempts}).`,
        );
        return;
      }

      case 'task.progress': {
        const task = await this.tasks.reportAgentProgress(
          agent.workspaceId,
          agent.id,
          message.taskId,
          message.leaseId,
          { percent: message.percent, message: message.message },
        );
        this.logger.debug(
          `Task ${task.id} progress ${message.percent}% from agent ${agent.id}.`,
        );
        // Progress renews the lease; tell the agent the new expiry so it does
        // not renew unnecessarily or assume it has been fenced.
        await this.sendRenewed(agent.id, task);
        return;
      }

      case 'task.checkpoint': {
        await this.tasks.recordAgentCheckpoint(
          agent.workspaceId,
          agent.id,
          message.taskId,
          message.leaseId,
          message.label,
          message.state,
        );
        return;
      }

      case 'task.complete': {
        const task = await this.tasks.reportAgentStatus(
          agent.workspaceId,
          agent.id,
          message.taskId,
          message.leaseId,
          'COMPLETED',
          undefined,
          message.summary,
          message.report,
          message.openApi,
        );
        this.logger.log(`Task ${task.id} completed by agent ${agent.id}.`);
        return;
      }

      case 'task.fail': {
        const task = await this.tasks.reportAgentStatus(
          agent.workspaceId,
          agent.id,
          message.taskId,
          message.leaseId,
          'FAILED',
          message.error,
        );
        this.logger.warn(`Task ${task.id} failed on agent ${agent.id}: ${message.error}`);
        return;
      }

      case 'task.renew': {
        const task = await this.tasks.renewAgentLease(
          agent.workspaceId,
          agent.id,
          message.taskId,
          message.leaseId,
        );
        await this.sendRenewed(agent.id, task);
        return;
      }
    }
  }

  private async rejectReport(
    agent: { readonly id: string; readonly workspaceId: string },
    message: AgentTaskClientMessage,
    error: HttpException,
  ): Promise<void> {
    const status = error.getStatus();
    const code =
      status === 404
        ? 'TASK_NOT_FOUND'
        : status === 409
          ? 'LEASE_CONFLICT'
          : status === 400
            ? 'INVALID_TASK_MESSAGE'
            : 'TASK_ACTION_FAILED';

    this.logger.warn(
      `Rejected ${message.type} for task ${message.taskId} from agent ${agent.id}: ${code} — ${this.errorMessage(error)}`,
    );

    const nack: AgentTaskNackMessage = {
      type: 'task.nack',
      version: '1.0',
      taskId: message.taskId,
      leaseId: 'leaseId' in message ? message.leaseId : null,
      code,
      message: this.errorMessage(error),
      // A domain rejection will be identical on retry; the agent must stop.
      retryable: false,
      timestamp: Date.now(),
    };

    await this.publishCommand(agent.id, agent.workspaceId, nack);
  }

  /**
   * Delivers one command to an agent over every available channel.
   *
   * The socket is the default channel for devices that should not reach Kafka;
   * Kafka remains the durable channel for older agents and other deployments.
   * A socket write is best effort, so a Kafka failure is still reported to the
   * caller even though the connected device may already have the command.
   */
  private async publishCommand(
    agentId: string,
    workspaceId: string,
    message: AgentTaskServerMessage,
  ): Promise<void> {
    this.gateway.sendTaskCommand(agentId, message);
    await this.bridge.publishCommand(agentId, workspaceId, message);
  }

  /* ---------------------------------------------------------------------- */
  /* Server to agent (commands)                                              */
  /* ---------------------------------------------------------------------- */

  private async offer(task: ExplorationTask): Promise<void> {
    if (!task.assignedAgentId || !task.leaseId || task.leaseExpiresAt === null) return;
    if (task.acknowledgedAt !== null) return;

    const message: AgentTaskOfferMessage = {
      type: 'task.offer',
      version: '1.0',
      agentId: task.assignedAgentId,
      task,
      leaseId: task.leaseId,
      leaseExpiresAt: task.leaseExpiresAt,
      attempt: task.attempts,
      timestamp: Date.now(),
    };

    // No presence check: the record waits in the topic until the agent's
    // consumer reads it, and a connected socket receives it immediately. An
    // agent that never returns simply lets the lease expire.
    await this.publishCommand(task.assignedAgentId, task.workspaceId, message);
  }

  private async sendControl(event: TaskControlEvent): Promise<void> {
    if (event.type === 'CANCELLED') {
      const message: AgentTaskCancelMessage = {
        type: 'task.cancel',
        version: '1.0',
        taskId: event.taskId,
        leaseId: event.leaseId,
        reason: event.reason,
        timestamp: Date.now(),
      };
      await this.publishCommand(event.agentId, event.workspaceId, message);
      return;
    }

    const message: AgentTaskPauseMessage = {
      type: 'task.pause',
      version: '1.0',
      taskId: event.taskId,
      reason: event.reason,
      timestamp: Date.now(),
    };
    await this.publishCommand(event.agentId, event.workspaceId, message);
  }

  private async sendRenewed(agentId: string, task: ExplorationTask): Promise<void> {
    if (!task.leaseId || task.leaseExpiresAt === null) return;
    const message: AgentTaskRenewedMessage = {
      type: 'task.renewed',
      version: '1.0',
      taskId: task.id,
      leaseId: task.leaseId,
      leaseExpiresAt: task.leaseExpiresAt,
      timestamp: Date.now(),
    };
    await this.publishCommand(agentId, task.workspaceId, message);
  }

  /* ---------------------------------------------------------------------- */
  /* Crawl results                                                          */
  /* ---------------------------------------------------------------------- */

  /**
   * Persists one streamed page, then mirrors it.
   *
   * The page is matched against the task's current agent and attempt, so a page
   * from a fenced execution is stored nowhere. Only a page the control plane
   * actually wrote is mirrored to the results topic, which keeps that topic a
   * statement of fact rather than of intent.
   */
  private async handleResult(envelope: StreamEnvelope<CrawlPageResult>): Promise<void> {
    await this.handleAgentPage(
      { id: envelope.agentId, workspaceId: envelope.workspaceId },
      envelope.payload,
    );
  }

  /**
   * Persists one page from either transport, then mirrors it.
   *
   * The page is matched against the task's current agent and attempt, so a page
   * from a fenced execution is stored nowhere. Only a page the control plane
   * actually wrote is mirrored to the results topic, which keeps that topic a
   * statement of fact rather than of intent.
   */
  private async handleAgentPage(
    agent: { readonly id: string; readonly workspaceId: string },
    page: CrawlPageResult,
  ): Promise<void> {
    const written = await this.tasks.recordCrawlPages(agent.workspaceId, agent.id, page.taskId, [
      page,
    ]);
    if (written === 0) {
      this.logger.debug(
        `Page ${page.sequence} of task ${page.taskId} was fenced or already stored.`,
      );
      return;
    }

    try {
      const envelope: StreamEnvelope<CrawlPageResult> = {
        envelope: 1,
        kind: 'result',
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        sentAt: Date.now(),
        payload: page,
      };
      await this.bridge.publishResult(envelope);
    } catch (error) {
      // The row is durable; a failed mirror is a lost notification, not a lost
      // observation. Retrying the record would rewrite nothing, so log instead.
      this.logger.warn(
        `Could not mirror page ${page.sequence} of task ${page.taskId}: ${(error as Error).message}`,
      );
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Lifecycle mirror                                                        */
  /* ---------------------------------------------------------------------- */

  private async publishEvent(event: TaskLifecycleEvent): Promise<void> {
    const task = event.task;
    const payload: TaskStreamEvent = {
      taskId: task.id,
      workspaceId: task.workspaceId,
      agentId: task.assignedAgentId ?? '',
      type: event.type,
      status: task.explorationStatus,
      occurredAt: task.updatedAt,
      detail: event.detail,
    };
    await this.bridge.publishEvent(payload);
  }

  private errorMessage(error: HttpException): string {
    const response = error.getResponse();
    if (typeof response === 'string') return response;
    const message = (response as { message?: unknown }).message;
    if (Array.isArray(message)) return message.join('; ');
    if (typeof message === 'string') return message;
    return error.message;
  }
}
