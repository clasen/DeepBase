const driver = require('./index.js');

module.exports = driver.default;
module.exports.SqliteDriver = driver.SqliteDriver;
module.exports.SqliteFastDriver = driver.SqliteFastDriver;
