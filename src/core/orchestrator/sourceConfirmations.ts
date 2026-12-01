import type { MoveCancel } from "@shared/placement";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

type ConfirmationsHost = {
  /** What waited on the task's lane, once its line confirmed the cancel. */
  deliverLane(taskId: string): void;
  broadcastCrewCounts(): void;
};

/**
 * A move to another computer, or its cancel, counts only once the heavy-run
 * line of the computer it leaves answered an order sent after it
 * (docs/heavy-runs.md, "A task that moves"). Until then the record keeps it
 * unconfirmed - the move's `unconfirmed`, the task's `move_cancel` - so a
 * look on any path, a restart included, sees it: an unconfirmed move does
 * not look for its safe pause, and an unconfirmed cancel holds the task's
 * lane. Each answer settles only the move or cancel it was asked for, by
 * its `at`.
 */
export class SourceConfirmations {
  /** Moves and cancels asked of their line in this run by task and `at`, so a tick asks each once and a restart asks again. */
  private readonly askedMoves = new Set<string>();
  private readonly askedCancels = new Set<string>();

  constructor(
    private readonly options: Pick<CrewSupervisorOptions, "tasks" | "moveChangedLine">,
    private readonly host: ConfirmationsHost,
    /** The move's look for its safe pause, once its line confirmed it. */
    private readonly look: (taskId: string) => void,
  ) {}

  /**
   * Resolves true once the move `at` names counts, looking for its safe
   * pause; false while it waits for its answer. A move written without
   * `unconfirmed`, off a computer out of reach, counts at once.
   */
  async move(taskId: string, from: string, at: number): Promise<boolean> {
    const move = this.options.tasks.get(taskId)?.shape?.computer_move;
    const line =
      move?.at === at && move.unconfirmed ? this.options.moveChangedLine?.(from) : undefined;
    this.askedMoves.add(`${taskId}:${at}`);
    if (!line) {
      if (!this.confirmMove(taskId, at)) this.look(taskId);
      return true;
    }
    void line.applied.then(() => this.confirmMove(taskId, at));
    return (await line.confirmed.catch(() => false)) && this.settledMove(taskId, at);
  }

  /**
   * Resolves true once the cancel `at` names counts, delivering what
   * waited; false while it waits for its answer. No cancel kept, off a
   * computer out of reach, delivers at once.
   */
  async cancel(taskId: string, cancel: MoveCancel | undefined): Promise<boolean> {
    if (!cancel) {
      this.host.deliverLane(taskId);
      return true;
    }
    this.askedCancels.add(`${taskId}:${cancel.at}`);
    const line = this.options.moveChangedLine?.(cancel.from);
    if (!line) return this.endCancel(taskId, cancel.at);
    void line.applied.then(() => this.endCancel(taskId, cancel.at));
    return (await line.confirmed.catch(() => false)) && this.endCancel(taskId, cancel.at);
  }

  /**
   * Asks again for a move or cancel this run has not asked for, such as
   * one a restart found unconfirmed. Runs on the shared tick and at boot,
   * before the boot's looks.
   */
  resume(record: TaskRecord): void {
    const move = record.shape?.computer_move;
    if (
      move?.phase === "waiting" &&
      move.unconfirmed &&
      !this.askedMoves.has(`${record.id}:${move.at}`)
    )
      void this.move(record.id, move.from, move.at);
    const cancel = record.shape?.move_cancel;
    if (cancel && !this.askedCancels.has(`${record.id}:${cancel.at}`))
      void this.cancel(record.id, cancel);
  }

  /** Whether the move `at` names is still the task's and was this call's to confirm; it then looks. */
  private confirmMove(taskId: string, at: number): boolean {
    if (!this.options.tasks.placement.confirmComputerMove(taskId, at)) return false;
    this.host.broadcastCrewCounts();
    this.look(taskId);
    return true;
  }

  /** The move `at` names counts: confirmed now, or by an answer that came first. */
  private settledMove(taskId: string, at: number): boolean {
    if (this.confirmMove(taskId, at)) return true;
    const move = this.options.tasks.get(taskId)?.shape?.computer_move;
    return move?.at === at && !move.unconfirmed;
  }

  private endCancel(taskId: string, at: number): boolean {
    if (!this.options.tasks.placement.endMoveCancel(taskId, at))
      return this.options.tasks.get(taskId)?.shape?.move_cancel?.at !== at;
    this.host.broadcastCrewCounts();
    this.host.deliverLane(taskId);
    return true;
  }
}

/** The answer to a move asked of a computer whose line has not confirmed it yet; served to the first mate. */
export function unconfirmedMove(handle: string, toName: string, fromName: string): string {
  // i18n-exempt: a tool answer served to the first mate
  return `Asked to move ${handle} to ${toName}; ${fromName} has not confirmed it yet, so it has not moved and its heavy runs there keep their places until ${fromName} answers.`;
}

/** The answer to a cancel the computer it stays on has not confirmed yet; served to the first mate. */
export function unconfirmedCancel(handle: string, fromName: string): string {
  // i18n-exempt: a tool answer served to the first mate
  return `${handle} stays on ${fromName}; ${fromName} has not confirmed it yet, so its heavy runs there are refused and messages to it wait until ${fromName} answers.`;
}
