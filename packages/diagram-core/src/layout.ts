// `arrangeTables` moved from `apps/gui/src/utils/arrangeTables.js`;
// `autoArrange` ported from `apps/gui/src/utils/autoArrange.js` using a
// DOM-free comment-height estimator so headless callers can arrange tables.

import dagre from "@dagrejs/dagre";

const { graphlib, layout } = dagre;
import {
  tableColorStripHeight,
  tableFieldHeight,
  tableHeaderHeight,
  tableWidth as defaultTableWidth,
} from "./constants.js";
import type { DrawDBRelationship, DrawDBTable } from "./schemas.js";

/** The only two things the layout pass writes, plus what it measures. */
export interface LayoutTable {
  x?: number;
  y?: number;
  fields: readonly unknown[];
}

/**
 * Lay parsed tables out in two rows, IN PLACE.
 *
 * `tableWidth` is a local 200 here — deliberately NOT the GUI's `tableWidth`
 * (220), which is why that constant stayed behind.
 */
export function arrangeTables(diagram: { tables: LayoutTable[] }): void {
  let maxHeight = -1;
  const tableWidth = 200;
  const gapX = 54;
  const gapY = 40;
  diagram.tables.forEach((table, i) => {
    if (i < diagram.tables.length / 2) {
      table.x = i * tableWidth + (i + 1) * gapX;
      table.y = gapY;
      const height =
        table.fields.length * tableFieldHeight +
        tableHeaderHeight +
        tableColorStripHeight;
      maxHeight = Math.max(height, maxHeight);
    } else {
      const index = diagram.tables.length - i - 1;
      table.x = index * tableWidth + (index + 1) * gapX;
      table.y = maxHeight + 2 * gapY;
    }
  });
}

const NODE_SEP = 60;
const RANK_SEP = 110;
const ISOLATED_GAP = 60;
const TARGET_RATIO = 16 / 9;
const MIN_RATIO = 1 / 3;
const MAX_RATIO = 4;

function estimateCommentHeight(
  comment: string | undefined,
  containerWidth: number,
  showComments: boolean,
  inset: number,
  maxLines: number,
): number {
  if (!comment || !showComments) return 0;
  const charsPerLine = Math.max(12, Math.floor((containerWidth - inset) / 7));
  const lines = comment
    .split("\n")
    .reduce(
      (sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)),
      0,
    );
  return Math.min(maxLines, Math.max(1, lines)) * 16 + 12;
}

function estimateTableSize(
  table: DrawDBTable,
  showComments: boolean,
  relatedFieldIds: Set<string> | undefined,
) {
  const width =
    typeof table.width === "number" && table.width > 0
      ? table.width
      : defaultTableWidth;
  const fields = table.collapsed
    ? table.fields.filter((f) => relatedFieldIds?.has(f.id))
    : table.fields;
  const fieldsHeight = fields.reduce(
    (sum, f) =>
      sum +
      tableFieldHeight +
      1 +
      estimateCommentHeight(f.comment, width, showComments, 40, 2),
    0,
  );
  const height =
    fieldsHeight +
    tableHeaderHeight +
    tableColorStripHeight +
    estimateCommentHeight(table.comment, width, showComments, 28, 5);
  return { width, height };
}

export interface AutoArrangeOptions {
  direction?: "LR" | "TB";
  showComments?: boolean;
}

export interface TablePosition {
  id: string;
  x: number;
  y: number;
}

/**
 * Compute dagre-based positions for unlocked tables in a diagram.
 * Connected tables are laid out with dagre (and aspect-ratio folded when
 * needed); isolated tables are packed cleanly beneath them.
 */
export function autoArrange(
  tables: readonly DrawDBTable[],
  relationships: readonly DrawDBRelationship[],
  options: AutoArrangeOptions = {},
): TablePosition[] {
  const direction = options.direction ?? "LR";
  const showComments = options.showComments ?? true;

  const movable = tables.filter((table) => !table.locked);
  const movableIds = new Set(movable.map((table) => table.id));

  const connectedIds = new Set<string>();
  const relatedByTable = new Map<string, Set<string>>();
  for (const r of relationships) {
    const addRel = (tid: string, fid: string) => {
      let set = relatedByTable.get(tid);
      if (!set) {
        set = new Set();
        relatedByTable.set(tid, set);
      }
      set.add(fid);
    };
    addRel(r.startTableId, r.startFieldId);
    addRel(r.endTableId, r.endFieldId);
    if (
      r.startTableId !== r.endTableId &&
      movableIds.has(r.startTableId) &&
      movableIds.has(r.endTableId)
    ) {
      connectedIds.add(r.startTableId);
      connectedIds.add(r.endTableId);
    }
  }

  const connected = movable.filter((t) => connectedIds.has(t.id));
  const isolated = movable.filter((t) => !connectedIds.has(t.id));

  const graph = new graphlib.Graph();
  graph.setGraph({ rankdir: direction, nodesep: NODE_SEP, ranksep: RANK_SEP });
  graph.setDefaultEdgeLabel(() => ({}));

  for (const table of connected) {
    graph.setNode(
      table.id,
      estimateTableSize(table, showComments, relatedByTable.get(table.id)),
    );
  }
  for (const r of relationships) {
    if (
      r.startTableId !== r.endTableId &&
      connectedIds.has(r.startTableId) &&
      connectedIds.has(r.endTableId)
    ) {
      graph.setEdge(r.startTableId, r.endTableId);
    }
  }

  layout(graph);

  const placed = connected.map((table) => {
    const node = graph.node(table.id) as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    return {
      id: table.id,
      x: node.x - node.width / 2,
      y: node.y - node.height / 2,
      width: node.width,
      height: node.height,
      rank: Math.round(node.x),
    };
  });

  const extent = () => ({
    width: Math.max(0, ...placed.map((p) => p.x + p.width)),
    height: Math.max(0, ...placed.map((p) => p.y + p.height)),
  });
  let { width: maxX, height: maxY } = extent();

  const ratio = maxY > 0 ? maxX / maxY : 1;
  if (
    direction === "LR" &&
    placed.length > 1 &&
    (ratio < MIN_RATIO || ratio > MAX_RATIO)
  ) {
    const ranks = new Map<number, typeof placed>();
    for (const p of [...placed].sort((a, b) => a.y - b.y)) {
      const list = ranks.get(p.rank) ?? [];
      list.push(p);
      ranks.set(p.rank, list);
    }
    const rankOrder = [...ranks.keys()].sort((a, b) => b - a);

    const buildColumns = (heightLimit: number) => {
      const columns: Array<{
        nodes: Array<{ p: (typeof placed)[number]; offset: number }>;
        width: number;
        height: number;
      }> = [];
      for (const rank of rankOrder) {
        const nodes = ranks.get(rank)!;
        const rankHeight = nodes.reduce(
          (sum, p) => sum + p.height + NODE_SEP,
          0,
        );
        const columnHeight =
          rankHeight / Math.max(1, Math.ceil(rankHeight / heightLimit));
        let column: (typeof columns)[number] | null = null;
        for (const p of nodes) {
          if (!column || column.height + p.height > columnHeight) {
            column = { nodes: [], width: 0, height: 0 };
            columns.push(column);
          }
          column.nodes.push({ p, offset: column.height });
          column.height += p.height + NODE_SEP;
          column.width = Math.max(column.width, p.width);
        }
      }
      return columns;
    };

    const placeColumns = (
      columns: ReturnType<typeof buildColumns>,
      bandWidth: number,
    ) => {
      const slots: Array<{
        column: (typeof columns)[number];
        x: number;
        y: number;
      }> = [];
      let x = 0;
      let y = 0;
      let width = 0;
      let bandHeight = 0;
      for (const column of columns) {
        let gap = x === 0 ? 0 : RANK_SEP;
        if (x > 0 && x + gap + column.width > bandWidth) {
          y += bandHeight + RANK_SEP;
          x = 0;
          gap = 0;
          bandHeight = 0;
        }
        slots.push({ column, x: x + gap, y });
        x += gap + column.width;
        width = Math.max(width, x);
        bandHeight = Math.max(bandHeight, column.height - NODE_SEP);
      }
      const height = Math.max(1, y + bandHeight);
      return {
        slots,
        score: Math.abs(Math.log(Math.max(1, width) / height / TARGET_RATIO)),
      };
    };

    const tallest = Math.max(...placed.map((p) => p.height + NODE_SEP));
    const longest = Math.max(
      ...[...ranks.values()].map((nodes) =>
        nodes.reduce((sum, p) => sum + p.height + NODE_SEP, 0),
      ),
    );
    let best: ReturnType<typeof placeColumns> | null = null;
    for (let step = 0; step <= 12; step++) {
      const columns = buildColumns(
        tallest * Math.pow(Math.max(1, longest / tallest), step / 12),
      );
      const totalWidth =
        columns.reduce((sum, c) => sum + c.width + RANK_SEP, 0) - RANK_SEP;
      for (let bands = 1; bands <= columns.length; bands++) {
        const candidate = placeColumns(columns, totalWidth / bands + 1);
        if (!best || candidate.score < best.score) best = candidate;
      }
    }
    if (best) {
      for (const { column, x, y } of best.slots) {
        for (const { p, offset } of column.nodes) {
          p.x = x;
          p.y = y + offset;
        }
      }
    }
    ({ width: maxX, height: maxY } = extent());
  }

  const positions: TablePosition[] = placed.map(({ id, x, y }) => ({
    id,
    x,
    y,
  }));

  if (isolated.length > 0) {
    const isolatedArea = isolated.reduce((sum, table) => {
      const { width, height } = estimateTableSize(
        table,
        showComments,
        relatedByTable.get(table.id),
      );
      return sum + (width + ISOLATED_GAP) * (height + ISOLATED_GAP);
    }, 0);
    const rowWidth = Math.max(
      maxX,
      Math.sqrt(isolatedArea * TARGET_RATIO),
      4 * defaultTableWidth + 3 * ISOLATED_GAP,
    );
    let x = 0;
    let y = connected.length > 0 ? maxY + RANK_SEP : 0;
    let rowHeight = 0;
    for (const table of isolated) {
      const { width, height } = estimateTableSize(
        table,
        showComments,
        relatedByTable.get(table.id),
      );
      if (x > 0 && x + width > rowWidth) {
        x = 0;
        y += rowHeight + ISOLATED_GAP;
        rowHeight = 0;
      }
      positions.push({ id: table.id, x, y });
      x += width + ISOLATED_GAP;
      rowHeight = Math.max(rowHeight, height);
    }
  }

  return positions;
}
