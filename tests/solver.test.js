import test from 'node:test';
import assert from 'node:assert/strict';
import {
  euclideanDistance,
  leastSquaresGradient,
  leastSquaresLoss,
  solveAnalytically,
  solveNumerically
} from '../src/solver.js';

const target = { x: 4, y: 3 };

const exactSatellites = [
  { id: 'A', x: 0, y: 0, rangeKm: 5 },
  { id: 'B', x: 10, y: 0, rangeKm: Math.sqrt(45) },
  { id: 'C', x: 0, y: 10, rangeKm: Math.sqrt(65) }
];

test('Евклідова відстань правильно обчислює відстань 3–4–5', () => {
  assert.equal(euclideanDistance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});

test('Аналітична трилатерація відновлює точні координати об’єкта', () => {
  const result = solveAnalytically(exactSatellites);

  assert.equal(result.ok, true);
  assert.ok(Math.abs(result.x - target.x) < 1e-9);
  assert.ok(Math.abs(result.y - target.y) < 1e-9);
});

test('Градієнтний спуск знаходить координати з малою похибкою', () => {
  const result = solveNumerically(exactSatellites);

  assert.equal(result.ok, true);
  assert.ok(Math.abs(result.x - target.x) < 1e-4, `x=${result.x}`);
  assert.ok(Math.abs(result.y - target.y) < 1e-4, `y=${result.y}`);
  assert.ok(result.rmsResidualKm < 1e-5);
});

test('Чисельний метод мінімізує суму квадратів похибок для неточних вимірювань', () => {
  const noisy = exactSatellites.map((satellite, index) => ({
    ...satellite,
    rangeKm: satellite.rangeKm + [0.03, -0.02, 0.01][index]
  }));

  const result = solveNumerically(noisy);

  assert.ok(result.loss >= 0);
  assert.ok(result.rmsResidualKm < 0.1);
  assert.ok(result.x >= 0 && result.x <= 100);
  assert.ok(result.y >= 0 && result.y <= 100);
});

test('Аналітичний метод виявляє вироджене розташування супутників на одній прямій', () => {
  const collinear = [
    { x: 0, y: 0, rangeKm: 10 },
    { x: 50, y: 0, rangeKm: 20 },
    { x: 100, y: 0, rangeKm: 30 }
  ];

  assert.equal(solveAnalytically(collinear).ok, false);
});

test('Градієнт функції найменших квадратів має скінченні значення', () => {
  const gradient = leastSquaresGradient(5, 5, exactSatellites);

  assert.ok(Number.isFinite(gradient.x));
  assert.ok(Number.isFinite(gradient.y));
  assert.ok(leastSquaresLoss(5, 5, exactSatellites) >= 0);
});