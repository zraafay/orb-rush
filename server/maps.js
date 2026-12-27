'use strict';
// Arena definitions. Coordinates are world units; the arena is 1000 x 720.
// Obstacles are axis-aligned rectangles that players and gems cannot enter.

const W = 1000;
const H = 720;

function wall(x, y, w, h) { return { x, y, w, h }; }

const MAPS = [
  {
    id: 'pillars',
    name: 'Neon Square',
    desc: 'Open floor with five pillars. Easy to dash and dodge.',
    w: W, h: H,
    obstacles: [
      wall(220, 200, 100, 100),
      wall(680, 200, 100, 100),
      wall(220, 420, 100, 100),
      wall(680, 420, 100, 100),
      wall(450, 310, 100, 100),
    ],
  },
  {
    id: 'cross',
    name: 'Crossfire',
    desc: 'Four long walls guard the center. Control the middle to win.',
    w: W, h: H,
    obstacles: [
      wall(440, 130, 120, 170),
      wall(440, 420, 120, 170),
      wall(180, 300, 180, 120),
      wall(640, 300, 180, 120),
    ],
  },
  {
    id: 'maze',
    name: 'Labyrinth',
    desc: 'Narrow paths and blind corners. Watch your back.',
    w: W, h: H,
    obstacles: [
      wall(140, 200, 260, 34),
      wall(600, 200, 260, 34),
      wall(140, 486, 260, 34),
      wall(600, 486, 260, 34),
      wall(420, 100, 34, 130),
      wall(546, 470, 34, 150),
      wall(200, 340, 160, 34),
      wall(640, 340, 160, 34),
      wall(440, 310, 120, 100),
    ],
  },
  {
    id: 'garden',
    name: 'Rock Garden',
    desc: 'Scattered rocks and a tall center wall. Great for ambushes.',
    w: W, h: H,
    obstacles: [
      wall(330, 120, 80, 80),
      wall(590, 120, 80, 80),
      wall(140, 300, 80, 120),
      wall(780, 300, 80, 120),
      wall(330, 520, 80, 80),
      wall(590, 520, 80, 80),
      wall(455, 300, 90, 120),
    ],
  },
];

const MAP_BY_ID = new Map(MAPS.map((m) => [m.id, m]));

module.exports = { MAPS, MAP_BY_ID };
