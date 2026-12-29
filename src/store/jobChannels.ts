import { logWarn } from "../logger";
import { registerTask, type BackgroundTask, type TaskResult } from "./backgroundTasks";

type Subscribe = (jobId: number, notify: () => void) => () => void;

/** A channel owns its native reader and either a timer or a progress subscription. */
export function createJobChannels(kind: "extension" | "folderSize", updates: number | Subscribe) {
  const channels = new Map<string, BackgroundTask>();

  function stop(channel: string) {
    channels.get(channel)?.dispose();
  }

  function start(
    channel: string,
    job: {
      open: () => number | Promise<number>;
      label?: string;
      hidden?: boolean;
      poll: (task: BackgroundTask, id: number) => TaskResult | null | Promise<TaskResult | null>;
      release: (id: number | undefined) => void;
      immediate?: boolean;
    },
  ) {
    stop(channel);
    let stopUpdates: (() => void) | undefined;
    let jobId: number | undefined;
    const task: BackgroundTask = registerTask(kind, {
      priority: "maintenance",
      label: job.label,
      hidden: job.hidden,
      cancel: () => task.finish("cancelled"),
      release() {
        stopUpdates?.();
        channels.delete(channel);
        job.release(jobId);
      },
    });
    channels.set(channel, task);
    let polling = false;
    let notified = false;
    async function poll() {
      if (task.disposed || jobId === undefined) return;
      if (polling) {
        if (typeof updates !== "number") notified = true;
        return;
      }
      polling = true;
      try {
        const pending = job.poll(task, jobId);
        const result = pending instanceof Promise ? await pending : pending;
        if (!task.disposed && result) task.finish(result);
      } catch (err) {
        task.finish("failed");
        logWarn("tasks", `Could not poll ${kind}`, err);
      } finally {
        polling = false;
        if (notified) {
          notified = false;
          void poll();
        }
      }
    }
    void task.ready.then(async (ready) => {
      if (!ready || task.disposed) return;
      try {
        const opened = job.open();
        jobId = typeof opened === "number" ? opened : await opened;
        if (task.disposed) {
          job.release(jobId);
          return;
        }
        if (typeof updates === "number") {
          const timer = setInterval(poll, updates);
          stopUpdates = () => clearInterval(timer);
          if (job.immediate) void poll();
        } else {
          stopUpdates = updates(jobId, poll);
          // A fast scan may already have finished before registration.
          if (task.disposed) stopUpdates();
          else void poll();
        }
      } catch (err) {
        task.finish("failed");
        logWarn("tasks", "Could not start " + kind, err);
      }
    });
  }

  function stopAll() {
    for (const task of Array.from(channels.values())) task.dispose();
  }
  return { start, stop, stopAll };
}
