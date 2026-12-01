import { Text, View } from "nsh";
import { Button as BaseButton, TitleBar } from "nsh/base";
import {
  activeTabId,
  closeTab,
  openNewTab,
  selectTab,
  tabs,
  tabTitle,
} from "../store";
import { Icon, IconButton, MOTION_CLASSES } from "../ui";

export function TabTitleBar() {
  return (
    <TitleBar class="h-10 items-end border-b border-border bg-background px-2 pt-1.5">
      <View class="flex-1 flex-row items-end gap-1 overflow-hidden">
        <Each of={tabs()} key={(t) => t.id}>
          {(tab) => {
            const isActive = () => tab().id === activeTabId();
            const canClose = () => tabs().length > 1;
            return (
              <View
                class={`h-8 max-w-52 min-w-32 flex-row items-center rounded-t-lg border-x border-t px-2.5 gap-2 ${
                  isActive()
                    ? "border-border bg-card"
                    : "border-transparent bg-transparent hover:bg-muted/70"
                } ${MOTION_CLASSES.hoverWash}`}
              >
                <BaseButton
                  role="tab"
                  selected={isActive()}
                  accessibilityLabel={tabTitle(tab())}
                  onPress={() => selectTab(tab().id)}
                  class="flex-1 min-w-0 flex-row items-center gap-2 py-1 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <Icon
                    name="folder"
                    size={14}
                    tone={isActive() ? "folder" : "muted"}
                  />
                  <Text
                    class={`flex-1 truncate text-xs ${
                      isActive()
                        ? "font-medium text-foreground"
                        : "text-muted-foreground"
                    }`}
                  >
                    {tabTitle(tab())}
                  </Text>
                </BaseButton>
                <If when={canClose()}>
                  <IconButton
                    icon="x"
                    size="xs"
                    accessibilityLabel={`Close ${tabTitle(tab())} tab`}
                    tooltip="Close tab"
                    onPress={() => closeTab(tab().id)}
                    class="size-5"
                  />
                </If>
              </View>
            );
          }}
        </Each>
        <View class="pb-1 ps-0.5">
          <IconButton
            icon="plus"
            size="xs"
            accessibilityLabel="New tab"
            tooltip="New tab"
            shortcut="Ctrl+T"
            onPress={() => openNewTab()}
          />
        </View>
      </View>
    </TitleBar>
  );
}
