module.exports = {
  module: {
    rules: [
      // The code for the kernel is a string in the bundle.
      { test: /\.py$/, type: 'asset/source' }
    ]
  }
};
