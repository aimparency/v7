# Layout experiments

Copy `projects.example.json` to `projects.local.json` and point it at local projects with `.bowman` data. The lab reads project snapshots and writes comparison files under `results/`.

```sh
pnpm layout-lab weighted-placement
pnpm layout-lab:summary weighted-placement
pnpm layout-lab:session weighted-placement
```

To run a subset, pass the names from `projects.local.json` after the experiment name. For example, `pnpm layout-lab weighted-placement v7`.

Weighted placement constructs coordinates from the connections, idea sizes, and available semantic neighbors. It visits branches in the order of their strongest parent links, allowing for cycles. A parent's contribution to the child's value determines its influence. Stronger connections prefer shorter distances and incur a higher cost when they cross other arrows.

The algorithm rejects positions with insufficient clearance, then scores the remaining candidates on arrow crossings, arrows through ideas, proximity to connected and similar ideas, and how much the layout expands. After the initial placement, two passes evaluate every idea with all of its connections in place. The comparison treats saved offsets as the baseline for measuring displacement and proposed file changes.

## Evaluating a layout

1. Compare both candidates on the same graph. Seed 0 uses stored offsets for the current solver, and other seeds jitter those offsets. Weighted placement produces the same coordinates on each seed.
2. Read crossings alongside crowding, weighted connection length, semantic neighbors, and area fill. Area fill is the percentage of the bounding rectangle occupied by idea circles. A denser layout can leave less room to follow arrows.
3. Open the rating session HTML for a blind, side-by-side comparison using the graph renderer. Check whether related ideas read as groups and whether you can follow the important arrows between groups.
4. Before integrating a candidate, repeat the comparison with the app's partial Apply behavior and browser positions. The lab scores full coordinates from a snapshot. Its file count estimates a full apply from rounded offsets, and browser-local positions are unavailable to the snapshot loader.
