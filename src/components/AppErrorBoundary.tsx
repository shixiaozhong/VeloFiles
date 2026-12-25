import { containerShape, panelStyle } from "../ui/chrome";
// Reusable NSH ErrorBoundary wrapper that logs unexpected UI exceptions to disk
// and renders a recoverable Fluent fallback card instead of crashing the whole window.
import type { JSX } from "nsh";
import { cleanup, Clipboard, ErrorBoundary, signal, View } from "nsh";
import { OsShell } from "os-shell";
import nshManifest from "../../nsh.json";
import { t } from "../i18n";
import { formatError, getLogDirPath, logError } from "../logger";
import { Button, Icon, Text } from "../ui";

export interface AppErrorBoundaryProps {
  /** Logical subsystem name written to the local log file (e.g. "workspace", "quick-look"). */
  scope: string;
  /** Optional custom heading shown in the fallback card. */
  title?: string;
  /** Optional Home recovery action (e.g. navigates active pane back to home://). */
  onGoHome?: () => void;
  children?: JSX.Element;
}

function ErrorFallbackCard(props: {
  scope: string;
  title?: string;
  error: unknown;
  reset: () => void;
  onGoHome?: () => void;
}) {
  const errorText = formatError(props.error);
  logError(props.scope, "Unhandled UI render error", props.error);

  const copied = signal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copiedTimer !== null) clearTimeout(copiedTimer);
  });

  const copyDetails = () => {
    const logDir = getLogDirPath();
    const lines = [
      `${nshManifest.name} v${nshManifest.version}`,
      `Scope: ${props.scope}`,
      `Error: ${errorText}`,
      ...(logDir ? [`Logs: ${logDir}`] : []),
    ].join("\n");
    void Clipboard.writeText(lines);
    copied.set(true);
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.set(false);
      copiedTimer = null;
    }, 2000);
  };

  const openLogs = () => {
    const dir = getLogDirPath();
    if (dir) {
      try {
        OsShell.openExternal(dir);
      } catch {
        // non-fatal
      }
    }
  };

  return (
    <View
      testID={`error-boundary-${props.scope}`}
      class="flex-1 items-center justify-center p-6"
    >
      <View style={panelStyle("card", true)} class="w-full max-w-[480px] gap-4 border border-destructive/30 bg-card p-5">
        <View class="flex-row items-start gap-3">
          <View style={containerShape()} class="size-9 shrink-0 items-center justify-center bg-destructive/12">
            <Icon name="alert-circle" size={18} tone="destructive" />
          </View>
          <View class="flex-1 min-w-0 gap-1">
            <Text class="text-sm font-semibold text-foreground">
              {props.title ?? t("errorBoundary.title")}
            </Text>
            <Text class="text-xs leading-5 text-muted-foreground">
              {t("errorBoundary.desc")}
            </Text>
          </View>
        </View>

        <View style={containerShape()} class="border border-border bg-muted/40 px-3 py-2">
          <Text class="select-text line-clamp-4 font-mono text-xs text-foreground">
            {errorText}
          </Text>
        </View>

        <View class="flex-row flex-wrap items-center gap-2">
          <Button
            label={t("errorBoundary.retry")}
            icon="refresh-cw"
            variant="primary"
            size="sm"
            testID={`error-boundary-retry-${props.scope}`}
            onPress={props.reset}
          />
          <If when={Boolean(props.onGoHome)}>
            <Button
              label={t("errorBoundary.goHome")}
              icon="home"
              variant="outline"
              size="sm"
              testID={`error-boundary-home-${props.scope}`}
              onPress={() => {
                props.onGoHome?.();
                props.reset();
              }}
            />
          </If>
          <Button
            label={copied() ? t("errorBoundary.copied") : t("errorBoundary.copyDetails")}
            icon={copied() ? "check" : "copy"}
            variant="outline"
            size="sm"
            onPress={copyDetails}
          />
          <Button
            label={t("errorBoundary.openLogs")}
            icon="folder-open"
            variant="ghost"
            size="sm"
            onPress={openLogs}
          />
        </View>
      </View>
    </View>
  );
}

export function AppErrorBoundary(props: AppErrorBoundaryProps) {
  return (
    <ErrorBoundary
      fallback={(error, reset) => (
        <ErrorFallbackCard
          scope={props.scope}
          title={props.title}
          error={error}
          reset={reset}
          onGoHome={props.onGoHome}
        />
      )}
    >
      {props.children}
    </ErrorBoundary>
  );
}
