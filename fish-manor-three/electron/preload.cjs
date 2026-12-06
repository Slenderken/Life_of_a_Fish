'use strict';

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('fishDesktop', {
  isElectron: true,
  platform: process.platform,
});
