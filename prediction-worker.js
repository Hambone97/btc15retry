/* Pure feature extraction off the UI thread. No storage or network requests. */
'use strict';
importScripts('model.js?v=16','continuous-learning.js?v=14');
self.onmessage=e=>{const {id,candles,price}=e.data||{};try{const start=performance.now();
 const features=BTCModel.featuresPair(candles,price),prepared=BTCContinuousLearning.prepare(candles,price);
 self.postMessage({id,features,prepared,ms:performance.now()-start});
}catch{self.postMessage({id,error:true});}};
