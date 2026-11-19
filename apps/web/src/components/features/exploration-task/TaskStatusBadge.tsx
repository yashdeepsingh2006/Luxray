import type {
  ExplorationTaskStatus,
  TaskProcessingStatus,
} from "@luxray/shared";

interface StatusStyle {
  readonly label: string;
  readonly badge: string;
  readonly dot: string;
}

const EXPLORATION_STATUS_STYLES: Record<ExplorationTaskStatus, StatusStyle> = {
  QUEUED: {
    label: "Queued",
    badge: "bg-zinc-800/60 text-zinc-300 border-zinc-700/50",
    dot: "bg-zinc-400",
  },
  INITIALIZING: {
    label: "Initializing",
    badge: "bg-sky-500/10 text-sky-300 border-sky-500/30",
    dot: "bg-sky-400 animate-pulse",
  },
  RUNNING: {
    label: "Running",
    badge: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
    dot: "bg-emerald-400 animate-pulse",
  },
  WAITING_FOR_AUTHENTICATION: {
    label: "Waiting for auth",
    badge: "bg-amber-500/10 text-amber-300 border-amber-500/30",
    dot: "bg-amber-400 animate-pulse",
  },
  PAUSED: {
    label: "Paused",
    badge: "bg-amber-500/10 text-amber-300 border-amber-500/30",
    dot: "bg-amber-400",
  },
  COMPLETED: {
    label: "Completed",
    badge: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
    dot: "bg-emerald-400",
  },
  FAILED: {
    label: "Failed",
    badge: "bg-rose-500/10 text-rose-400 border-rose-500/30",
    dot: "bg-rose-400",
  },
  CANCELLED: {
    label: "Cancelled",
    badge: "bg-zinc-800/60 text-zinc-400 border-zinc-700/50",
    dot: "bg-zinc-500",
  },
};

const PROCESSING_STATUS_STYLES: Record<TaskProcessingStatus, StatusStyle> = {
  NOT_STARTED: {
    label: "Not started",
    badge: "bg-zinc-800/60 text-zinc-400 border-zinc-700/50",
    dot: "bg-zinc-500",
  },
  QUEUED: {
    label: "Queued",
    badge: "bg-sky-500/10 text-sky-300 border-sky-500/30",
    dot: "bg-sky-400",
  },
  PROCESSING: {
    label: "Processing",
    badge: "bg-cyan-500/10 text-cyan-300 border-cyan-500/30",
    dot: "bg-cyan-400 animate-pulse",
  },
  COMPLETED: {
    label: "Processed",
    badge: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
    dot: "bg-emerald-400",
  },
  FAILED: {
    label: "Processing failed",
    badge: "bg-rose-500/10 text-rose-400 border-rose-500/30",
    dot: "bg-rose-400",
  },
};

function StatusPill({ style }: { style: StatusStyle }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-medium border ${style.badge}`}
    >
      <span className={`w-2 h-2 rounded-full ${style.dot}`} />
      {style.label}
    </span>
  );
}

export function ExplorationStatusBadge({
  status,
}: {
  status: ExplorationTaskStatus;
}) {
  return <StatusPill style={EXPLORATION_STATUS_STYLES[status]} />;
}

export function ProcessingStatusBadge({
  status,
}: {
  status: TaskProcessingStatus;
}) {
  return <StatusPill style={PROCESSING_STATUS_STYLES[status]} />;
}
