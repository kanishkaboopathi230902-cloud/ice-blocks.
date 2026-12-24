/* Single-screen ice-block training layouts.
 * Legend:
 *   # = stone wall (immovable boundary / obstacle)
 *   . = ice floor
 *   G = target pedestal (goal)
 *   B = ice block on ice floor
 *   * = ice block already resting on a target pedestal
 *   P = player start on ice floor
 *   + = player start on target pedestal
 *   ' ' = outer snow void (outside playfield)
 */
(function (root) {
  'use strict';

  const TRAINING_LEVELS = [
    {
      id: 1,
      shortTitle: 'First Push',
      title: 'First Push',
      lesson: 'Push ice blocks onto the glowing pedestals. You cannot pull — avoid corners and dead walls.',
      stuckTip: 'An ice block can only be pushed, never pulled. Once trapped in a corner or bare wall, press Z to undo.',
      grid: [
        '#########',
        '#..#.#..#',
        '#.PB..G.#',
        '#.......#',
        '#..B..G.#',
        '#..#.#..#',
        '#########',
      ],
      guides: [
        { from: [3, 2], to: [6, 2], label: 'Push right' },
      ],
      calloutCells: [
        { x: 1, y: 1, label: 'Corner trap' },
        { x: 7, y: 1, label: 'Corner trap' },
        { x: 1, y: 5, label: 'Corner trap' },
        { x: 7, y: 5, label: 'Corner trap' },
      ],
    },
    {
      id: 2,
      shortTitle: 'Wall Pin',
      title: 'Wall Pin',
      lesson: 'Keep blocks off bare walls. Without a pedestal along that edge, a wall-pinned block is lost.',
      stuckTip: 'A block touching a bare wall can only slide along it and can never be pushed back off.',
      grid: [
        '#########',
        '#.......#',
        '#..B.B..#',
        '#...P...#',
        '#...#...#',
        '#..G.G..#',
        '#########',
      ],
      guides: [],
      calloutCells: [
        { x: 4, y: 1, label: 'Bare wall' },
      ],
    },
    {
      id: 3,
      shortTitle: 'Walk Around',
      title: 'Walk Around',
      lesson: 'Step around each block to push from the safe side instead of shoving it into a dead pocket.',
      stuckTip: 'Check where the block will go before pushing. Walking around costs nothing — there is no timer.',
      grid: [
        '##########',
        '#...#....#',
        '#.P.B..G.#',
        '#...#..#.#',
        '#..B..G..#',
        '#........#',
        '##########',
      ],
      guides: [],
      calloutCells: [
        { x: 8, y: 1, label: 'Corner trap' },
        { x: 1, y: 5, label: 'Corner trap' },
      ],
    },
    {
      id: 4,
      shortTitle: 'Ice Pair',
      title: 'Ice Pair',
      lesson: 'Two blocks pressed side-by-side along a wall freeze each other — even when pedestals sit on that wall.',
      stuckTip: 'Alone, a block can slide along this wall to a pedestal. Beside another block, neither can move.',
      grid: [
        '##########',
        '#G......G#',
        '#..B..B..#',
        '#...P.#..#',
        '#..#..#..#',
        '#........#',
        '##########',
      ],
      guides: [],
      calloutCells: [
        { x: 4, y: 1, label: 'Keep apart' },
      ],
    },
    {
      id: 5,
      shortTitle: 'Sanctuary',
      title: 'Quiet Sanctuary',
      lesson: 'Bring all three ice blocks home at your own pace. Watch corners, bare walls, and pairs.',
      stuckTip: 'Toggle Stuck Zones (H) anytime to reveal dead tiles, or step back calmly with Z.',
      grid: [
        '###########',
        '#.........#',
        '#..B.B.B..#',
        '#..#...#..#',
        '#..G.P.G..#',
        '#....G....#',
        '###########',
      ],
      guides: [],
      calloutCells: [],
    },
  ];

  root.TRAINING_LEVELS = TRAINING_LEVELS;
})(typeof window !== 'undefined' ? window : globalThis);
