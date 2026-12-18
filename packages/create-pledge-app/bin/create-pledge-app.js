#!/usr/bin/env node
// Plain syntax up to the version check, so old Node versions print this
// message instead of failing on a missing `fetch` or newer syntax.
var major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error('create-pledge-app needs Node.js 20 or newer (you have ' + process.versions.node + ').\nUpgrade from https://nodejs.org and run it again.');
  process.exit(1);
}
import('../dist/index.js').then(function (m) { return m.createApp(); });
