export {};
const ByteStream = require('../../../DataStream/ByteStream');
module.exports = class HomeReadyMessage {
  ByteStream: any;
  constructor() {
    this.ByteStream = new ByteStream();
  }
  decode() {}
  process(messaging) {
    messaging.onHomeReady(this.ByteStream.payload);
  }
};
