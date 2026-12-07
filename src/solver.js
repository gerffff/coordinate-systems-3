/**
 * Математичні функції для двовимірної GPS-трилатерації.
 * Усі координати та відстані задаються в кілометрах.
 */

export function euclideanDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function validateSatellites(satellites) {
  if (!Array.isArray(satellites) || satellites.length !== 3) {
    throw new Error('Для трилатерації потрібні рівно три супутники.');
  }

  for (const satellite of satellites) {
    if (![satellite.x, satellite.y, satellite.rangeKm].every(Number.isFinite)) {
      throw new Error('Координати та відстані супутників мають бути скінченними числами.');
    }
    if (satellite.rangeKm < 0) {
      throw new Error('Відстань до супутника не може бути від’ємною.');
    }
  }
}

function calculateRmsResidual(x, y, satellites) {
  const squared = satellites.reduce((sum, satellite) => {
    const residual = Math.hypot(x - satellite.x, y - satellite.y) - satellite.rangeKm;
    return sum + residual * residual;
  }, 0);
  return Math.sqrt(squared / satellites.length);
}

/**
 * Аналітичний метод: віднімаємо рівняння першого кола від двох інших,
 * отримуємо систему двох лінійних рівнянь і розв'язуємо її за Крамером.
 * Для неточних вимірювань це лінеаризована оцінка, тому нев'язка може бути > 0.
 */
export function solveAnalytically(satellites) {
  validateSatellites(satellites);
  const [s1, s2, s3] = satellites;

  const a1 = 2 * (s2.x - s1.x);
  const b1 = 2 * (s2.y - s1.y);
  const c1 = s2.x ** 2 + s2.y ** 2 - s1.x ** 2 - s1.y ** 2
    + s1.rangeKm ** 2 - s2.rangeKm ** 2;

  const a2 = 2 * (s3.x - s1.x);
  const b2 = 2 * (s3.y - s1.y);
  const c2 = s3.x ** 2 + s3.y ** 2 - s1.x ** 2 - s1.y ** 2
    + s1.rangeKm ** 2 - s3.rangeKm ** 2;

  const determinant = a1 * b2 - a2 * b1;
  const scale = Math.max(1, Math.abs(a1), Math.abs(b1), Math.abs(a2), Math.abs(b2));
  if (Math.abs(determinant) < 1e-10 * scale * scale) {
    return {
      ok: false,
      reason: 'Геометрія супутників вироджена: їхні координати майже лежать на одній прямій.'
    };
  }

  const x = (c1 * b2 - c2 * b1) / determinant;
  const y = (a1 * c2 - a2 * c1) / determinant;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, reason: 'Аналітичний розрахунок повернув некоректні координати.' };
  }

  return {
    ok: true,
    x,
    y,
    rmsResidualKm: calculateRmsResidual(x, y, satellites)
  };
}

/** Цільова функція: половина суми квадратів різниць розрахованих і виміряних відстаней. */
export function leastSquaresLoss(x, y, satellites) {
  return 0.5 * satellites.reduce((sum, satellite) => {
    const residual = Math.hypot(x - satellite.x, y - satellite.y) - satellite.rangeKm;
    return sum + residual * residual;
  }, 0);
}

/** Аналітичний градієнт функції втрат за x та y. */
export function leastSquaresGradient(x, y, satellites) {
  let gradientX = 0;
  let gradientY = 0;

  for (const satellite of satellites) {
    const dx = x - satellite.x;
    const dy = y - satellite.y;
    const distance = Math.max(Math.hypot(dx, dy), 1e-12);
    const residual = distance - satellite.rangeKm;
    gradientX += residual * dx / distance;
    gradientY += residual * dy / distance;
  }

  return { x: gradientX, y: gradientY };
}

function clampToZone(value) {
  return Math.min(100, Math.max(0, value));
}

function runGradientDescent(start, satellites, options) {
  const maxIterations = options.maxIterations ?? 2500;
  const gradientTolerance = options.gradientTolerance ?? 1e-8;
  const initialStep = options.initialStep ?? 1;

  let x = clampToZone(start.x);
  let y = clampToZone(start.y);
  let loss = leastSquaresLoss(x, y, satellites);
  let iterations = 0;
  let converged = false;

  for (; iterations < maxIterations; iterations += 1) {
    const gradient = leastSquaresGradient(x, y, satellites);
    const gradientNorm = Math.hypot(gradient.x, gradient.y);

    if (gradientNorm < gradientTolerance) {
      converged = true;
      break;
    }

    // Backtracking line search: зменшуємо крок, доки функція втрат не знизиться.
    let step = initialStep;
    let nextX = x;
    let nextY = y;
    let nextLoss = loss;
    let improved = false;

    for (let attempt = 0; attempt < 35; attempt += 1) {
      nextX = clampToZone(x - step * gradient.x);
      nextY = clampToZone(y - step * gradient.y);
      nextLoss = leastSquaresLoss(nextX, nextY, satellites);

      if (nextLoss < loss - 1e-14) {
        improved = true;
        break;
      }
      step *= 0.5;
    }

    if (!improved) {
      converged = gradientNorm < 1e-5;
      break;
    }

    const improvement = loss - nextLoss;
    x = nextX;
    y = nextY;
    loss = nextLoss;

    if (improvement < 1e-13) {
      converged = true;
      break;
    }
  }

  return {
    x,
    y,
    loss,
    iterations,
    converged,
    rmsResidualKm: Math.sqrt((2 * loss) / satellites.length)
  };
}

/**
 * Чисельний метод — власна реалізація градієнтного спуску.
 * Для зменшення залежності від початкового наближення запускаємо алгоритм
 * із центроїда та декількох точок сітки й обираємо результат з найменшою втратою.
 */
export function solveNumerically(satellites, options = {}) {
  validateSatellites(satellites);

  const centroid = satellites.reduce(
    (acc, satellite) => ({ x: acc.x + satellite.x / 3, y: acc.y + satellite.y / 3 }),
    { x: 0, y: 0 }
  );
  const starts = [centroid, { x: 50, y: 50 }];
  for (const x of [0, 50, 100]) {
    for (const y of [0, 50, 100]) starts.push({ x, y });
  }

  let best = null;
  for (const start of starts) {
    const candidate = runGradientDescent(start, satellites, options);
    if (!best || candidate.loss < best.loss) best = candidate;
  }

  return {
    ok: true,
    ...best
  };
}
