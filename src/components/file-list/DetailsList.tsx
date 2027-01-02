import { cleanup, computed, effect, List, Scroll, signal, View, type JSX, type ListProps, type ListRef } from "nsh";
import type { TrashItem } from "os-shell";
import { autoFitNameColumn, compactView, detailsColumnWidths, paneState } from "../../store";
import { Text, TruncatedText } from "../../ui";
import { rowState } from "../../ui/chrome";
import type { DetailsListRow } from "./FileListChrome";
import type { ViewabilityListener } from "./listVisibility";
import {
  createMarqueeController, estimateDetailsContentHeight, hitTestDetailsRows,
  MarqueeOverlay, type MarqueeTarget,
} from "./marqueeSelection";

export function createDetailsLayout(mode: () => "directory" | "dual" | "search" | "trash") {
  const detailsViewportWidth = signal(0);
  const cols = computed(() => {
    const raw = detailsColumnWidths();
    const view = mode();
    const isGlobal = view === "search";
    const trash = view === "trash";
    const showKind = view === "directory";
    const actionsWidth = isGlobal ? 58 : 0;
    const date = trash ? raw.deleted : raw.modified;
    const location = trash ? raw.location : 0;
    const fixedNonName = date + location + (showKind ? raw.kind : 0) + raw.size + actionsWidth + 18;
    const avail = detailsViewportWidth();
    const autoFit = autoFitNameColumn();

    if (isGlobal) {
      const usable =
        avail > 0 ? Math.max(520, Math.floor(avail - 16)) : raw.name + fixedNonName + 260;
      const nameWidth = autoFit
        ? Math.min(raw.name, Math.max(160, Math.floor(usable * 0.28)))
        : raw.name;
      const locationWidth = Math.max(140, usable - nameWidth - fixedNonName);
      const rowWidth = nameWidth + locationWidth + fixedNonName;
      return {
        name: nameWidth,
        location: locationWidth,
        date,
        kind: raw.kind,
        size: raw.size,
        actions: actionsWidth,
        rowWidth,
      };
    }

    const nameWidth =
      autoFit && avail > 0 && raw.name + fixedNonName > avail - 16
        ? Math.max(120, Math.floor(avail - 16 - fixedNonName))
        : raw.name;
    const rowWidth = nameWidth + fixedNonName;
    return {
      name: nameWidth,
      location,
      date,
      kind: raw.kind,
      size: raw.size,
      actions: 0,
      rowWidth,
    };
  });
  return {
    cols,
    resize(width: number) {
      if (width > 0 && Math.abs(width - detailsViewportWidth()) >= 2) detailsViewportWidth.set(width);
    },
  };
}

export function detailsRowClass(selected: boolean, focused: boolean, drop = false) {
  return `${compactView() ? "h-6" : "h-7"} w-full flex-row items-center border px-2 focus-visible:outline-none ${rowState(selected, focused, drop)}`;
}

export function DetailsCells(props: {
  layout: ReturnType<typeof createDetailsLayout>;
  location?: string;
  date: string;
  kind?: string;
  size: string;
  children: JSX.Element;
}) {
  const cols = props.layout.cols;
  return (
    <>
      <View style={{ width: cols().name }}
        class="shrink-0 overflow-hidden flex-row items-center gap-2 pe-2">
        {props.children}
      </View>
      <If when={props.location !== undefined}>
        <View style={{ width: cols().location }}
          class="shrink-0 overflow-hidden flex-row items-center px-2">
          <TruncatedText text={props.location ?? ""} variant="detail"
            class="min-w-0 flex-1 overflow-hidden truncate text-muted-foreground" />
        </View>
      </If>
      <Text style={{ width: cols().date }} variant="detail"
        class="shrink-0 truncate px-2 text-muted-foreground tabular-nums">
        {props.date}
      </Text>
      <If when={props.kind !== undefined}>
        <Text style={{ width: cols().kind }} variant="detail"
          class="shrink-0 truncate px-2 text-muted-foreground">
          {props.kind}
        </Text>
      </If>
      <Text style={{ width: cols().size }} variant="detail"
        class="shrink-0 truncate px-2 text-right text-muted-foreground tabular-nums">
        {props.size}
      </Text>
    </>
  );
}

type Row = DetailsListRow | TrashItem;
type Marquee = ReturnType<typeof createMarqueeController>;

// Keep column alignment, row measurement and the blank selection gutter identical
// for directories and the Recycle Bin. Each caller owns its own commands and IDs.
export function DetailsList<T extends Row>(props: {
  layout: ReturnType<typeof createDetailsLayout>;
  rows: ListProps<T>["each"];
  groupCount?: number;
  target: MarqueeTarget;
  header: JSX.Element;
  onBlankPress: () => void;
  onListRef?: (list: ListRef | undefined) => void;
  onViewableItemsChange?: ViewabilityListener;
  onScrollOffset?: (offset: number) => void;
  onPrefetch?: ListProps<T>["onPrefetch"];
  children: (row: () => T, marquee: Marquee) => JSX.Element;
}) {
  const pane = () => props.target.pane?.() ?? "trash";
  const width = () => props.layout.cols().rowWidth;
  let list: ListRef | undefined;
  cleanup(() => props.onListRef?.(undefined));
  const marquee = createMarqueeController({
    ...props.target,
    getListRef: () => list,
    hitTest: (rect, _, range) => hitTestDetailsRows(props.rows, rect, range, width()),
    estimateContentHeight: () => estimateDetailsContentHeight(
      { length: props.rows.length, groupCount: props.groupCount ?? 0 }, compactView(),
    ),
  });
  // A final asynchronous measurement must never select rows from a newer listing.
  const source = () => props.target.pane ? paneState(props.target.pane()).path : props.rows;
  let previous = source();
  effect(() => {
    const next = source();
    if (previous === next) return;
    previous = next;
    if (props.target.pane) marquee.resetScroll();
    else marquee.cancel();
  });
  const clear = () => {
    if (!marquee.wasJustEnded()) props.onBlankPress();
  };
  return (
    <Scroll
      horizontal
      testID={`pane-${pane()}-details-scroll`}
      class="flex-1 min-w-0"
      contentClass="flex-col min-w-full h-full"
      contentStyle={{ width: width() + 16 }}
      onLayout={(e) => props.layout.resize(e.bounds.size.width)}
    >
      <View class="flex-row items-center border-b border-border/70 bg-transparent px-2">
        <View style={{ width: width() }} class="shrink-0 flex-row items-center px-2">
          {props.header}
        </View>
        <View class="flex-1 min-w-0" />
      </View>
      <View
        ref={marquee.setContainerRef}
        onLayout={(e) => marquee.onContainerLayout(e.bounds.size.width, e.bounds.size.height)}
        onTouchStartCapture={marquee.onTouchStartCapture}
        onMoveShouldSetResponder={marquee.onMoveShouldSetResponder}
        onResponderTerminationRequest={marquee.onResponderTerminationRequest}
        onResponderGrant={marquee.onResponderGrant}
        onResponderMove={marquee.onResponderMove}
        onResponderRelease={marquee.onResponderRelease}
        onResponderTerminate={marquee.onResponderTerminate}
        class="relative flex-1 min-w-0"
      >
        <List
          ref={(r) => {
            list = r;
            props.onListRef?.(r);
          }}
          testID={pane() === "trash" ? "trash-list" : `pane-${pane()}-list`}
          each={props.rows}
          keyExtractor={(row) => row.id}
          viewabilityConfig={{ itemVisibleThreshold: 1 }}
          onViewableItemsChange={props.onViewableItemsChange}
          estimatedItemSize={compactView() ? 24 : 28}
          onPress={clear}
          onScroll={(e) => {
            marquee.onScroll(e.offset.y, e.size.height, e.contentSize.height);
            props.onScrollOffset?.(e.offset.y);
          }}
          onPrefetch={props.onPrefetch}
          class="flex-1"
          contentClass="px-2 py-0.5 gap-0"
        >
          {(row, index) => {
            const group = () => {
              const item = row();
              return "kind" in item && item.kind === "group";
            };
            return (
              <View
                ref={(r) => marquee.trackRow(r, index)}
                class={group() ? "w-full" : "w-full flex-row items-center"}
              >
                {props.children(row, marquee)}
                <If when={!group()}>
                  <View testID={`pane-${pane()}-row-gutter`} onPress={clear}
                    class="flex-1 min-w-0 self-stretch" />
                </If>
              </View>
            );
          }}
        </List>
        <MarqueeOverlay pane={pane()} rect={marquee.visualRect} />
      </View>
    </Scroll>
  );
}
