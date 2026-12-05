// Small vector helpers. Vectors are Float32Arrays; everything stored and searched is unit length, so cosine similarity is a dot product.

// values -> a unit-length Float32Array (the norm is taken in double precision).
export function unit(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i] * values[i];
  const norm = Math.sqrt(sum) || 1;
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[i] / norm;
  return out;
}

// The unit-length weighted mean of vectors (weights default to 1 each).
export function meanUnit(vectors, weights = null) {
  const sum = new Float64Array(vectors[0].length);
  vectors.forEach((v, k) => {
    const w = weights ? weights[k] : 1;
    for (let i = 0; i < sum.length; i++) sum[i] += w * v[i];
  });
  return unit(sum);
}
