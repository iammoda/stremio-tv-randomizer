// Bound optional work so a tracking outage cannot hold up ordinary selection.
function withTimeout(operation, milliseconds) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Optional operation timed out')), milliseconds);
  });
  return Promise.race([Promise.resolve().then(operation), timeout])
    .finally(() => clearTimeout(timer));
}

module.exports = { withTimeout };
