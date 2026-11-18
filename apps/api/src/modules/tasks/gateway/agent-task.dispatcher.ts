import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type {
  AgentTaskCancelMessage,
  AgentTaskOfferMessage,
  AgentTaskPauseMessage,
  AgentTaskRenewedMessage,
  AgentTaskClientMessage,
  ExplorationTask,
} from '@luxray/shared';
import {
  AgentsWebSocketServer,
  type AgentTaskHandler,
} from '../../agents/gateway/agents-websocket.server';
import {
  ExplorationTasksService,
  type TaskControlEvent,
} from '../services/exploration-tasks.service';

/**
 * Bridges the durable task service and the agent transport.
 *
 * Every decision about leases and lifecycle state stays in the service; this
 * class only converts events into protocol frames and routes agent actions
 * back. It is registered by the tasks module so the agents module never
 * depends on tasks.
 */
@Injectable()
export class AgentTaskDispatcher implements AgentTaskHandler, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentTaskDispatcher.name);
  private unsubscribeAssignment: (() => void) | null = null;
  private unsubscribeControl: (() => void) | null = null;

  constructor(
    private readonly gateway: AgentsWebSocketServer,
    private readonly tasks: ExplorationTasksService,
  ) {}

  public onModuleInit(): void {
    this.gateway.setTaskHandler(this);
    this.unsubscribeAssignment = this.tasks.onAssignment((task) => {
      this.offer(task);
    });
    this.unsubscribeControl = this.tasks.onControl((event) => {
      this.sendControl(event);
    });
  }

  public onModuleDestroy(): void {
    this.unsubscribeAssignment?.();
    this.unsubscribeAssignment = null;
    this.unsubscribeControl?.();
    this.unsubscribeControl = null;
    this.gateway.setTaskHandler(null);
  }

  public async onAgentConnected(agent: {
    readonly id: string;
    readonly workspaceId: string;
  }): Promise<void> {
    const pending = await this.tasks.listPendingAssignments(agent.workspaceId, agent.id);
    if (pending.length === 0) return;

    this.logger.log(`Replaying ${pending.length} pending task offer(s) to agent ${agent.id}.`);
    for (const task of pending) {
      this.offer(task);
    }
  }

  public onAgentDisconnected(agentId: string): void {
    // Leases are intentionally left alone: the agent may reconnect and keep
    // executing. The expiry sweep is the only authority that reclaims work.
    this.logger.debug(`Agent ${agentId} disconnected; leases remain until expiry.`);
  }

  public async handleTaskMessage(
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
        this.sendRenewed(agent.id, task);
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
        this.sendRenewed(agent.id, task);
        return;
      }
    }
  }

  private offer(task: ExplorationTask): void {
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

    if (!this.gateway.sendToAgent(task.assignedAgentId, message)) {
      // Not online: the offer is durable (acknowledged_at is still null) and
      // will be replayed when the agent connects.
      this.logger.debug(
        `Task ${task.id} is pending for offline agent ${task.assignedAgentId}.`,
      );
    }
  }

  private sendControl(event: TaskControlEvent): void {
    if (event.type === 'CANCELLED') {
      const message: AgentTaskCancelMessage = {
        type: 'task.cancel',
        version: '1.0',
        taskId: event.taskId,
        leaseId: event.leaseId,
        reason: event.reason,
        timestamp: Date.now(),
      };
      this.gateway.sendToAgent(event.agentId, message);
      return;
    }

    const message: AgentTaskPauseMessage = {
      type: 'task.pause',
      version: '1.0',
      taskId: event.taskId,
      reason: event.reason,
      timestamp: Date.now(),
    };
    this.gateway.sendToAgent(event.agentId, message);
  }

  private sendRenewed(agentId: string, task: ExplorationTask): void {
    if (!task.leaseId || task.leaseExpiresAt === null) return;
    const message: AgentTaskRenewedMessage = {
      type: 'task.renewed',
      version: '1.0',
      taskId: task.id,
      leaseId: task.leaseId,
      leaseExpiresAt: task.leaseExpiresAt,
      timestamp: Date.now(),
    };
    this.gateway.sendToAgent(agentId, message);
  }
}
