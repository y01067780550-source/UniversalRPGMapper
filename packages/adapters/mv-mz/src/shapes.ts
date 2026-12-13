// Coordinates are measured in half-tiles. Each tuple is in drawing order
// (NW, NE, SW, SE). A map stores the shape itself, even if a neighbour was
// subsequently edited, so never infer a shape from neighbouring tiles.
export type Quarter = readonly [x: number, y: number]
type Shape = readonly [Quarter, Quarter, Quarter, Quarter]

const W = 1,
  N = 2,
  E = 4,
  S = 8
const NW = 0,
  NE = 1,
  SW = 2,
  SE = 3

// Floor shape numbers enumerate outlines, then variants of each outline.
// The second column specifies which corners can have an inward notch,
// in order from the least to the most significant bit of the variant.
const outlines: ReadonlyArray<readonly [edges: number, corners: readonly number[]]> = [
  [0, [NW, NE, SE, SW]],
  [W, [NE, SE]],
  [N, [SE, SW]],
  [E, [SW, NW]],
  [S, [NW, NE]],
  [W | E, []],
  [N | S, []],
  [W | N, [SE]],
  [N | E, [SW]],
  [E | S, [NW]],
  [S | W, [NE]],
  [W | N | E, []],
  [W | N | S, []],
  [W | E | S, []],
  [N | E | S, []],
  [W | N | E | S, []],
]

function quadrants(at: (corner: number) => Quarter): Shape {
  return [at(NW), at(NE), at(SW), at(SE)]
}

function column(corner: number, edges: number): number {
  return corner & 1 ? (edges & E ? 3 : 1) : edges & W ? 0 : 2
}

function row(corner: number, edges: number): number {
  return corner & 2 ? (edges & S ? 3 : 1) : edges & N ? 0 : 2
}

function buildFloors(): Shape[] {
  const shapes: Shape[] = []
  for (const [edges, corners] of outlines) {
    for (let variant = 0; variant < 1 << corners.length; variant++) {
      shapes.push(
        quadrants((corner) => {
          const bit = corners.indexOf(corner)
          if (bit >= 0 && variant & (1 << bit)) return [2 + (corner & 1), corner >> 1]
          return [column(corner, edges), 2 + row(corner, edges)]
        }),
      )
    }
  }
  // The last selector uses the standalone sample in the upper left.
  shapes.push(quadrants((corner) => [corner & 1, corner >> 1]))
  return shapes
}

export const floors: readonly Shape[] = buildFloors()
export const walls: readonly Shape[] = Array.from({ length: 16 }, (_, edges) =>
  quadrants((corner) => [column(corner, edges), row(corner, edges)]),
)
export const waterfalls: readonly Shape[] = [0, W, E, W | E].map((edges) =>
  quadrants((corner) => [column(corner, edges), corner >> 1]),
)
