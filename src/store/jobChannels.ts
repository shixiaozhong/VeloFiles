import { logWarn } from "../logger";
import { registerTask, type BackgroundTask, type TaskResult } from "./backgroundTasks";

/** A channel owns one native reader and its timer. Replacing it invalidates queued polls. */
export function createJobChannels(kind: "gitStatus" | "folderSize", interval: number) {
  const channels = new Map<string, BackgroundTask>();

  function stop(channel: string) {
    channels.get(channel)?.dispose();
  }

  function start(
    channel: string,
    job: {
      open: () => number;
      label?: string;
      hidden?: boolean;
      poll: (task: BackgroundTask, id: number) => TaskResult | null;
      release: (id: number | undefined) => void;
      immediate?: boolean;
    },
  ) {
    stop(channel);
    let timer: ReturnType<typeof setInterval> | undefined;
    let jobId: number | undefined;
    const task: BackgroundTask = registerTask(kind, {
      priority: "maintenance",
      label: job.label,
      hidden: job.hidden,
      cancel: () => task.finish("cancelled"),
      release() {
        if (timer !== undefined) clearInterval(timer);
        channels.delete(channel);
        job.release(jobId);
      },
    });
    channels.set(channel, task);
    function poll() {
      if (task.disposed || jobId === undefined) return;
      try {
        const result = job.poll(task, jobId);
        if (result) task.finish(result);
      } catch (err) {
        task.finish("failed");
        logWarn("tasks", `Could not poll ${kind}`, err);
      }
    }
    void task.ready.then((ready) => {
      if (!ready || task.disposed) return;
      try {
        jobId = job.open();
        timer = setInterval(poll, interval);
        if (job.immediate) poll();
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
