const search = require('./index.js');

module.exports = search.default;
module.exports.fullTextSearch = search.fullTextSearch;
module.exports.SearchPlugin = search.SearchPlugin;
module.exports.tokenize = search.tokenize;
