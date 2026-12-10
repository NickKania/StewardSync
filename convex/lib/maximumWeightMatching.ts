/** Hungarian assignment for a rectangular nonnegative weight matrix. */
export function maximumWeightMatching(weights: number[][]): number[] {
  const rows = weights.length;
  const columns = weights[0].length;
  const rowPotential = Array<number>(rows + 1).fill(0);
  const columnPotential = Array<number>(columns + 1).fill(0);
  const rowAtColumn = Array<number>(columns + 1).fill(0);
  const previous = Array<number>(columns + 1).fill(0);

  for (let row = 1; row <= rows; row++) {
    rowAtColumn[0] = row;
    const slack = Array<number>(columns + 1).fill(Infinity);
    const visited = Array<boolean>(columns + 1).fill(false);
    let column = 0;
    do {
      visited[column] = true;
      const activeRow = rowAtColumn[column];
      let delta = Infinity;
      let next = 0;
      for (let other = 1; other <= columns; other++) {
        if (visited[other]) continue;
        const cost = -weights[activeRow - 1][other - 1] -
          rowPotential[activeRow] - columnPotential[other];
        if (cost < slack[other]) {
          slack[other] = cost;
          previous[other] = column;
        }
        if (slack[other] < delta) {
          delta = slack[other];
          next = other;
        }
      }
      for (let other = 0; other <= columns; other++) {
        if (visited[other]) {
          rowPotential[rowAtColumn[other]] += delta;
          columnPotential[other] -= delta;
        } else {
          slack[other] -= delta;
        }
      }
      column = next;
    } while (rowAtColumn[column] !== 0);

    do {
      const prior = previous[column];
      rowAtColumn[column] = rowAtColumn[prior];
      column = prior;
    } while (column !== 0);
  }

  const assignment = Array<number>(rows);
  for (let column = 1; column <= columns; column++) {
    if (rowAtColumn[column]) assignment[rowAtColumn[column] - 1] = column - 1;
  }
  return assignment;
}
