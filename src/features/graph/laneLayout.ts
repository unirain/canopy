import type { CommitGraphNode } from '../../types/ipc';

/** Deterministic color palette for commit graph branch lanes (`DEC-007`). */
export const LANE_COLORS = [
  'var(--accent)', // Primary trunk
  'var(--add-fg)', // Secondary branch
  '#9333ea', // Violet
  '#ea580c', // Orange
  '#0891b2', // Cyan
  '#db2777', // Pink
  '#ca8a04', // Amber-gold
  '#4f46e5', // Indigo
] as const;

export const WIP_LANE_COLOR = 'var(--warn-fg)';

export interface GraphPassingLane {
  column: number;
  colorIndex: number;
  isWip: boolean;
}

export interface GraphEdge {
  /** `'in'` connects top of row (`y=0`) to node center; `'out'` connects node center to bottom (`y=rowHeight`). */
  direction: 'in' | 'out';
  fromColumn: number;
  toColumn: number;
  colorIndex: number;
  isDashed: boolean;
  targetSha?: string;
}

export interface GraphRowLayout {
  node: CommitGraphNode;
  rowIndex: number;
  column: number;
  colorIndex: number;
  /** Active lanes passing vertically through this row without touching `node`. */
  passingLanes: GraphPassingLane[];
  /** Incoming (top -> node) and outgoing (node -> bottom) segments anchored at `node`. */
  edges: GraphEdge[];
  /** Sorted occupied column indices entering the top boundary of this row. */
  activeColumnsBefore: number[];
  /** Sorted occupied column indices exiting the bottom boundary of this row. */
  activeColumnsAfter: number[];
}

export interface ComputedGraphLayout {
  rows: GraphRowLayout[];
  maxColumns: number;
}

interface LaneSlot {
  expectedSha: string;
  colorIndex: number;
  isWip: boolean;
}

export function getLaneColor(colorIndex: number, isWip = false): string {
  if (isWip) {
    return WIP_LANE_COLOR;
  }
  const len = LANE_COLORS.length;
  const normalized = ((colorIndex % len) + len) % len;
  return LANE_COLORS[normalized];
}

function findLeftmostFreeColumn(lanes: Array<LaneSlot | null>): number {
  for (let i = 0; i < lanes.length; i += 1) {
    if (lanes[i] === null) {
      return i;
    }
  }
  return lanes.length;
}

function findLeftmostExpectedColumn(
  lanes: Array<LaneSlot | null>,
  sha: string
): number {
  for (let i = 0; i < lanes.length; i += 1) {
    if (lanes[i]?.expectedSha === sha) {
      return i;
    }
  }
  return -1;
}

function collectOccupiedColumns(lanes: Array<LaneSlot | null>): number[] {
  const cols: number[] = [];
  for (let i = 0; i < lanes.length; i += 1) {
    if (lanes[i] !== null) {
      cols.push(i);
    }
  }
  return cols;
}

function trimTrailingNulls(lanes: Array<LaneSlot | null>): void {
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
    lanes.pop();
  }
}

function deduplicateParents(parents: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const p of parents) {
    if (p && !seen.has(p)) {
      seen.add(p);
      unique.push(p);
    }
  }
  return unique;
}

/**
 * Pure, deterministic topological lane-assignment algorithm (`DEC-007`).
 *
 * Handles linear chains, branch forks, 2-parent merges, octopus merges (3+ parents),
 * root commits, orphan branches, detached `HEAD`, truncated pagination boundaries,
 * and synthetic `WIP` nodes while guaranteeing:
 * - Zero overlapping active columns on every row.
 * - Strict row-to-row boundary continuity (`rows[i].activeColumnsAfter == rows[i+1].activeColumnsBefore`).
 * - Leftmost-trunk stability (primary branch remains anchored in column 0).
 */
export function computeGraphLayout(
  nodes: readonly CommitGraphNode[]
): ComputedGraphLayout {
  const rows: GraphRowLayout[] = [];
  let activeLanes: Array<LaneSlot | null> = [];
  let nextColorSeq = 0;
  let maxColumns = 0;

  const allocateColor = (avoidColors: ReadonlySet<number> = new Set()): number => {
    const paletteLen = LANE_COLORS.length;
    for (let attempt = 0; attempt < paletteLen; attempt += 1) {
      const candidate = (nextColorSeq + attempt) % paletteLen;
      if (!avoidColors.has(candidate)) {
        nextColorSeq = (candidate + 1) % paletteLen;
        return candidate;
      }
    }
    const fallback = nextColorSeq % paletteLen;
    nextColorSeq = (fallback + 1) % paletteLen;
    return fallback;
  };

  for (let rowIndex = 0; rowIndex < nodes.length; rowIndex += 1) {
    const node = nodes[rowIndex];
    const activeColumnsBefore = collectOccupiedColumns(activeLanes);

    const matchingCols: number[] = [];
    for (let c = 0; c < activeLanes.length; c += 1) {
      if (activeLanes[c]?.expectedSha === node.sha) {
        matchingCols.push(c);
      }
    }

    let column: number;
    let colorIndex: number;
    if (matchingCols.length > 0) {
      column = matchingCols[0];
      colorIndex = activeLanes[column]!.colorIndex;
    } else {
      column = findLeftmostFreeColumn(activeLanes);
      if (node.isWip) {
        colorIndex = 0;
        if (nextColorSeq === 0) {
          nextColorSeq = 1;
        }
      } else {
        const neighborColors = new Set<number>();
        if (column > 0 && activeLanes[column - 1] !== null) {
          neighborColors.add(activeLanes[column - 1]!.colorIndex);
        }
        if (column + 1 < activeLanes.length && activeLanes[column + 1] !== null) {
          neighborColors.add(activeLanes[column + 1]!.colorIndex);
        }
        colorIndex = allocateColor(neighborColors);
      }
    }

    // Passing lanes are all active lanes NOT targeting this commit.
    // Since `column` is either in `matchingCols` or was empty, `passingLanes` is strictly disjoint from `column`.
    const passingLanes: GraphPassingLane[] = [];
    for (let c = 0; c < activeLanes.length; c += 1) {
      const slot = activeLanes[c];
      if (slot !== null && slot.expectedSha !== node.sha) {
        passingLanes.push({
          column: c,
          colorIndex: slot.colorIndex,
          isWip: slot.isWip,
        });
      }
    }

    const edges: GraphEdge[] = [];
    for (const c of matchingCols) {
      const slot = activeLanes[c]!;
      edges.push({
        direction: 'in',
        fromColumn: c,
        toColumn: column,
        colorIndex: slot.colorIndex,
        isDashed: slot.isWip,
      });
    }

    // Prepare next row's lane table by clearing all lanes consumed by `node`.
    const nextLanes: Array<LaneSlot | null> = activeLanes.slice();
    while (nextLanes.length <= column) {
      nextLanes.push(null);
    }
    for (const c of matchingCols) {
      nextLanes[c] = null;
    }
    nextLanes[column] = null;

    const parents = deduplicateParents(node.parents);
    for (let pIdx = 0; pIdx < parents.length; pIdx += 1) {
      const parentSha = parents[pIdx];
      const existingCol = findLeftmostExpectedColumn(nextLanes, parentSha);

      if (pIdx === 0) {
        if (existingCol !== -1 && existingCol < column) {
          // Converge leftward into an already-active lane for this parent to keep the trunk compact.
          edges.push({
            direction: 'out',
            fromColumn: column,
            toColumn: existingCol,
            colorIndex,
            isDashed: node.isWip,
            targetSha: parentSha,
          });
        } else {
          // Preserve first-parent lineage straight down `column`.
          nextLanes[column] = {
            expectedSha: parentSha,
            colorIndex,
            isWip: node.isWip,
          };
          edges.push({
            direction: 'out',
            fromColumn: column,
            toColumn: column,
            colorIndex,
            isDashed: node.isWip,
            targetSha: parentSha,
          });
        }
      } else if (existingCol !== -1) {
        // Secondary/octopus parent already tracked in another active lane -> curve into it.
        const targetColor = nextLanes[existingCol]!.colorIndex;
        edges.push({
          direction: 'out',
          fromColumn: column,
          toColumn: existingCol,
          colorIndex: targetColor,
          isDashed: false,
          targetSha: parentSha,
        });
      } else {
        // Allocate a fresh non-colliding column for this merge / octopus parent.
        const newCol = findLeftmostFreeColumn(nextLanes);
        const avoid = new Set<number>([colorIndex]);
        if (newCol > 0 && nextLanes[newCol - 1] !== null) {
          avoid.add(nextLanes[newCol - 1]!.colorIndex);
        }
        if (newCol + 1 < nextLanes.length && nextLanes[newCol + 1] !== null) {
          avoid.add(nextLanes[newCol + 1]!.colorIndex);
        }
        const newColor = allocateColor(avoid);
        while (nextLanes.length <= newCol) {
          nextLanes.push(null);
        }
        nextLanes[newCol] = {
          expectedSha: parentSha,
          colorIndex: newColor,
          isWip: false,
        };
        edges.push({
          direction: 'out',
          fromColumn: column,
          toColumn: newCol,
          colorIndex: newColor,
          isDashed: false,
          targetSha: parentSha,
        });
      }
    }

    trimTrailingNulls(nextLanes);
    const activeColumnsAfter = collectOccupiedColumns(nextLanes);

    const rowMaxCol = Math.max(
      column + 1,
      activeColumnsBefore.length > 0
        ? activeColumnsBefore[activeColumnsBefore.length - 1] + 1
        : 0,
      activeColumnsAfter.length > 0
        ? activeColumnsAfter[activeColumnsAfter.length - 1] + 1
        : 0
    );
    if (rowMaxCol > maxColumns) {
      maxColumns = rowMaxCol;
    }

    rows.push({
      node,
      rowIndex,
      column,
      colorIndex,
      passingLanes,
      edges,
      activeColumnsBefore,
      activeColumnsAfter,
    });

    activeLanes = nextLanes;
  }

  return {
    rows,
    maxColumns: Math.max(maxColumns, nodes.length > 0 ? 1 : 0),
  };
}
