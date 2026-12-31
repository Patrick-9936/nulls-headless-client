export {};
const ByteStream = require('../../../DataStream/ByteStream');
module.exports = class ServerHelloMessage {
  ByteStream: any;
  constructor() {
    this.ByteStream = new ByteStream();
  }
  decode() {}
  process(messaging) {
    messaging.sendPepperLogin();
  }
};
