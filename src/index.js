'use strict';

module.exports = {
  constants: require('./constants'),
  asarCodec: require('./asar/asar-codec'),
  pathResolver: require('./core/path-resolver'),
  openWith: require('./core/open-with'),
  fileActions: require('./core/file-actions'),
  domMatcher: require('./core/dom-matcher'),
  menuBuilder: require('./core/menu-builder'),
  locator: require('./patcher/locator'),
  anchors: require('./patcher/anchors'),
  installer: require('./patcher/installer'),
};
