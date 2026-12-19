import { computed, linkedSignal, View } from "nsh";
import { DataTable, type DataTableColumn, type DataTableSort } from "nsh/base";
import type { TablePreview } from "file-preview";
import { compareNatural } from "../../format";
import { t } from "../../i18n";
import { Text } from "../../ui";

export function TablePreviewBody(props: { table: TablePreview }) {
  const sort = linkedSignal<DataTableSort | null>(() => {
    void props.table;
    return null;
  });

  const columns = computed<DataTableColumn[]>(() =>
    props.table.headers.map((h, i) => ({
      key: String(i),
      title: h || t("quickLook.tableCol", { index: i + 1 }),
      width: 140,
      minWidth: 64,
      maxWidth: 480,
      sortable: true,
      // NSH 0.10.1 autoFit re-borrows row-header state during measurement.
      // Keep the declared initial width and allow manual resizing.
      autoFit: false,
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

  return (
    <View class="flex-1 min-h-0">
      <View class="h-8 flex-row items-center justify-between border-b border-border bg-card px-4">
        <Text class="text-xs font-medium text-muted-foreground tabular-nums">
          {t("quickLook.tableSummary", {
            cols: props.table.headers.length,
            rows: props.table.totalRows,
          })}
        </Text>
        <If when={props.table.truncated}>
          <Text class="text-xs text-muted-foreground">
            {t("quickLook.tableTruncated", { rows: props.table.rows.length })}
          </Text>
        </If>
      </View>
      <DataTable
        columns={columns()}
        data={sortedRows()}
        sort={sort()}
        onSortChange={(e) => sort.set(e.sort)}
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
