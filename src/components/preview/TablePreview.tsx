import { computed, signal, View } from "nsh";
import { DataTable, type DataTableColumn, type DataTableRef, type DataTableSort } from "nsh/base";
import type { TablePreview } from "file-preview";
import { compareNatural } from "../../format";
import { t } from "../../i18n";
import { Text } from "../../ui";
import { previewPosition, rememberScroll } from "./previewPosition";

export function TablePreviewBody(props: { table: TablePreview; revision: string }) {
  const position = previewPosition(props.revision);
  const sort = signal<DataTableSort | null>(position.sort ?? null);
  let table: DataTableRef;
  const onScroll = rememberScroll(position, (offset) => table.scrollToOffset(offset, false));

  // The native table handles moves while mounted. On remount its array data
  // must follow the restored columns, while sort keys keep their original index.
  const order = position.order?.length === props.table.headers.length
    ? position.order.map(Number)
    : null;
  const columns = computed<DataTableColumn[]>(() =>
    (order ?? props.table.headers.map((_, i) => i)).map((i) => ({
      key: String(i),
      title: props.table.headers[i] || t("quickLook.tableCol", { index: i + 1 }),
      width: position.widths?.[i] ?? 140,
      minWidth: 64,
      maxWidth: 480,
      sortable: true,
      autoFit: position.widths?.[i] === undefined,
      fitPadding: 32,
      resizable: true,
      movable: true,
    })),
  );

  const sortedRows = computed<string[][]>(() => {
    const s = sort();
    const base = props.table.rows;
    if (!s) return base;
    const colIdx = Number(s.key);
    if (!Number.isFinite(colIdx) || colIdx < 0) return base;
    const factor = s.direction === "descending" ? -1 : 1;
    return [...base].sort((a, b) => {
      const av = a[colIdx] ?? "";
      const bv = b[colIdx] ?? "";
      return compareNatural(av, bv) * factor;
    });
  });

  const rows = computed(() => order
    ? sortedRows().map((row) => order.map((i) => row[i] ?? ""))
    : sortedRows());

  return (
    <View class="flex-1 min-h-0">
      <View class="h-8 flex-row items-center justify-between border-b border-border bg-card px-4">
        <Text variant="detail" class="font-medium text-muted-foreground tabular-nums">
          {t("quickLook.tableSummary", {
            cols: props.table.headers.length,
            rows: props.table.totalRows,
          })}
        </Text>
        <If when={props.table.truncated}>
          <Text variant="detail" class="text-muted-foreground">
            {t("quickLook.tableTruncated", { rows: props.table.rows.length })}
          </Text>
        </If>
      </View>
      <DataTable
        testID="quick-look-table"
        ref={(ref) => { table = ref; }}
        onScroll={onScroll}
        onColumnMove={({ order }) => { position.order = order; }}
        onColumnResize={({ key, width }) => { (position.widths ??= {})[key] = width; }}
        columns={columns()}
        data={rows()}
        sort={sort()}
        onSortChange={(e) => {
          position.sort = e.sort;
          sort.set(e.sort);
        }}
        stripe
        rowHeader
        cellSelectable
        cellRangeSelectable
        resizableColumns
        movableColumns
        rowHeight={28}
        headerHeight={32}
        fontSize={12}
        accessibilityLabel={t("quickLook.tableA11y")}
        classes={{
          root: "bg-background",
          header: "border-b border-border bg-muted/60",
          headerCell: "border-r border-border/50 px-2.5 text-xs font-semibold text-foreground",
          row: "border-b border-border/40 bg-background",
          rowOdd: "bg-muted/25",
          rowHover: "bg-muted/50",
          rowSelected: "bg-accent",
          cell: "border-r border-border/30 px-2.5 text-xs text-foreground",
          cellSelected: "bg-accent",
          rowHeader: "border-r border-border/50 bg-card text-xs text-muted-foreground tabular-nums",
          rowHeaderCorner: "border-r border-b border-border bg-muted/60",
          resizeHandle: "bg-border hover:bg-primary",
        }}
        class="flex-1"
      />
    </View>
  );
}
