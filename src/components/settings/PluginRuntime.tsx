import { panelStyle } from "../../ui/chrome";
import { cleanup, effect, signal, View } from "nsh";
import { PluginHost } from "plugin-host";
import { t } from "../../i18n";
import { getInstalledPlugin, localizedPluginText } from "../../store";
import { Badge, Button, Text } from "../../ui";
import { PluginTrustBadge } from "./PluginTrustBadge";
import { PluginBetaBadge } from "./PluginBetaBadge";

interface Usage {
  cpu: number | null;
  workingSet: number;
  peakCommit: number;
  read: number;
  written: number;
}

interface RuntimeRow {
  id: string;
  calls: number;
  active: number;
  elapsedMs: number;
  reused: number;
  failures: number;
  timeouts: number;
  trips: number;
  paused: boolean;
  p95: number | null;
  workers: { pid: number; seconds: number; usage: Usage | null }[];
}

function bytes(value?: number) {
  if (value == null) return "—";
  return value < 1048576 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1048576).toFixed(1)} MiB`;
}

function name(id: string) {
  const m = getInstalledPlugin(id)?.manifest;
  return m ? localizedPluginText(m.name, m.nameZh) : id;
}

export function PluginRuntime() {
  const rows = signal<RuntimeRow[] | null>(null);
  const failed = signal(false);
  let disposed = false;
  let generation = 0;
  let pending = false;
  async function refresh() {
    if (pending) return;
    pending = true;
    const seq = generation;
    try {
      const data = JSON.parse(await PluginHost.runtimeSnapshot()) as RuntimeRow[];
      if (!disposed && seq === generation) {
        rows.set(data);
        failed.set(false);
      }
    } catch {
      if (!disposed) failed.set(true);
    } finally {
      pending = false;
      if (!disposed && seq !== generation) void refresh();
    }
  }
  effect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    cleanup(() => { disposed = true; clearInterval(timer); });
  });

  return (
    <View testID="plugins-runtime" class="gap-3">
      <Text variant="detail" class="text-muted-foreground">
        {failed() ? t("settings.plugins.runtimeError") : rows() == null ? t("settings.plugins.runtimeLoading")
          : rows()?.length ? t("settings.plugins.runtimeInfo") : t("settings.plugins.runtimeEmpty")}
      </Text>
      <Each of={rows() ?? []} key={(row) => row.id}>
        {(row) => (
          <View testID={`plugin-runtime-${row().id}`} style={panelStyle("card")} class="gap-2 border p-4">
            <View class="flex-row flex-wrap items-center gap-2">
              <Text class="font-semibold text-foreground">{name(row().id)}</Text>
              <If when={getInstalledPlugin(row().id)?.manifest}>
                {(manifest) => (
                  <>
                    <PluginBetaBadge beta={manifest().beta} />
                    <PluginTrustBadge testID={`runtime-trust-${row().id}`} manifest={manifest()} />
                  </>
                )}
              </If>
              <Badge tone="muted" label={row().paused ? t("settings.plugins.runtimePaused")
                : row().active ? t("settings.plugins.runtimeBusy") : row().workers.length
                ? t("settings.plugins.runtimeIdle") : t("settings.plugins.runtimeStopped")} />
              <View class="flex-1" />
              <If when={row().workers.length > 0 && !row().active}>
                <Button testID={`runtime-stop-${row().id}`} variant="outline" size="sm"
                  label={t("settings.plugins.runtimeStop")}
                  onPress={() => { PluginHost.stopService(row().id); generation++; void refresh(); }} />
              </If>
            </View>
            <Text variant="detail" class="text-foreground tabular-nums">
              {t("settings.plugins.runtimeStats", {
                calls: row().calls, reuse: row().calls ? Math.round(row().reused * 100 / row().calls) + "%" : "—",
                avg: row().calls ? (row().elapsedMs / row().calls).toFixed(2) : "—", p95: row().p95?.toFixed(2) ?? "—",
              })}
            </Text>
            <Text variant="detail" class="text-muted-foreground tabular-nums">
              {t("settings.plugins.runtimeFaults", { errors: row().failures, timeouts: row().timeouts, trips: row().trips })}
            </Text>
            <Each of={row().workers} key={(item) => item.pid}>
              {(w) => (
                <View class="flex-row flex-wrap gap-3 border-t border-border pt-2">
                  <Text variant="detail" class="text-foreground tabular-nums">
                    {`PID ${w().pid}   ·   ${w().seconds} s   ·   CPU ${w().usage?.cpu == null ? "—" : w().usage?.cpu?.toFixed(1) + "%"}`}
                  </Text>
                  <Text variant="detail" class="text-muted-foreground tabular-nums">
                    {t("settings.plugins.runtimeMemory", { mem: bytes(w().usage?.workingSet), peak: bytes(w().usage?.peakCommit) })}
                  </Text>
                  <Text variant="detail" class="text-muted-foreground tabular-nums">
                    {t("settings.plugins.runtimeIO", { read: bytes(w().usage?.read), written: bytes(w().usage?.written) })}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        )}
      </Each>
    </View>
  );
}
