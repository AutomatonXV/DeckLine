const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel) => (callback) => {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('deckline', {
  init: () => ipcRenderer.invoke('app:init'),
  retryDatabase: () => ipcRenderer.invoke('app:retry-database'),
  listCards: () => ipcRenderer.invoke('cards:list'),
  saveDecks: (decks) => ipcRenderer.invoke('store:save-decks', decks),
  saveInventory: (inventory) => ipcRenderer.invoke('store:save-inventory', inventory),
  saveSettings: (settings) => ipcRenderer.invoke('store:save-settings', settings),
  getPriceHistory: () => ipcRenderer.invoke('history:get'),
  startBulkImages: () => ipcRenderer.invoke('images:start-bulk'),
  stopBulkImages: () => ipcRenderer.invoke('images:stop-bulk'),
  cachedImageCount: () => ipcRenderer.invoke('images:cached-count'),
  onBulkProgress: subscribe('images:progress'),
  onCardsUpdated: subscribe('cards:updated'),
  openTcgplayerSearch: (name) => ipcRenderer.invoke('market:open-search', name),
  openMarketUrl: (url) => ipcRenderer.invoke('market:open-url', url),
  cancelMarketSearch: () => ipcRenderer.invoke('market:cancel'),
  notifyMarketComplete: (summary) => ipcRenderer.invoke('market:notify-complete', summary),
  findTcgplayerOffers: (name) => ipcRenderer.invoke('market:find-offers', name),
  onMarketProgress: subscribe('market:progress')
});
