const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deckline', {
  findCardByName: (name) => ipcRenderer.invoke('cards:by-name', name),
  suggestCardNames: (name) => ipcRenderer.invoke('cards:suggest-names', name),
  findCardsByIds: (ids) => ipcRenderer.invoke('cards:by-ids', ids),
  openTcgplayerSearch: (name) => ipcRenderer.invoke('market:open-search', name),
  openMarketUrl: (url) => ipcRenderer.invoke('market:open-url', url),
  cancelMarketSearch: () => ipcRenderer.invoke('market:cancel'),
  notifyMarketComplete: (summary) => ipcRenderer.invoke('market:notify-complete', summary),
  findTcgplayerOffers: (name) => ipcRenderer.invoke('market:find-offers', name),
  onMarketProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('market:progress', listener);
    return () => ipcRenderer.removeListener('market:progress', listener);
  }
});
