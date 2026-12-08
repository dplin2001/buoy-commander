import { NUS_SERVICE, NUS_RX, NUS_TX } from './protocol.js';

// Web Bluetooth link to the hub's Nordic UART (Bluefruit UART) service.
export class BleTransport {
  constructor({ onText, onState, log }) {
    this.onText = onText; this.onState = onState; this.log = log || (() => {});
    this.device = null; this.rx = null; this.tx = null;
    this.userDisconnect = false; this.reconnectTries = 0;
    this.decoder = new TextDecoder();
    this.kind = 'ble';
  }

  static available() { return !!(navigator.bluetooth && navigator.bluetooth.requestDevice); }

  get connected() { return !!(this.device && this.device.gatt && this.device.gatt.connected && this.rx); }
  get name() { return this.device ? (this.device.name || 'Hub') : ''; }

  async connect({ acceptAll = false } = {}) {
    if (!BleTransport.available()) throw new Error('This browser has no Web Bluetooth. On iPhone/iPad open this page in the Bluefy app.');
    const opts = acceptAll
      ? { acceptAllDevices: true, optionalServices: [NUS_SERVICE] }
      : { filters: [{ services: [NUS_SERVICE] }], optionalServices: [NUS_SERVICE] };
    this.device = await navigator.bluetooth.requestDevice(opts);
    this.device.addEventListener('gattserverdisconnected', () => this._onDisconnected());
    this.userDisconnect = false;
    await this._open();
  }

  async _open() {
    this.onState('connecting', this.name);
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(NUS_SERVICE);
    this.rx = await svc.getCharacteristic(NUS_RX);
    this.tx = await svc.getCharacteristic(NUS_TX);
    this.tx.addEventListener('characteristicvaluechanged', e => {
      const v = e.target.value;
      this.onText(this.decoder.decode(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), { stream: true }));
    });
    await this.tx.startNotifications();
    this.reconnectTries = 0;
    this.onState('connected', this.name);
  }

  async write(bytes) {
    if (!this.connected) throw new Error('Not connected');
    const p = this.rx.properties || {};
    if (p.writeWithoutResponse && this.rx.writeValueWithoutResponse) return this.rx.writeValueWithoutResponse(bytes);
    if (this.rx.writeValueWithResponse && p.write) return this.rx.writeValueWithResponse(bytes);
    return this.rx.writeValue(bytes);
  }

  async _onDisconnected() {
    this.rx = null; this.tx = null;
    if (this.userDisconnect) { this.onState('disconnected'); return; }
    // Unexpected drop (out of range, buoy power): retry with backoff.
    while (!this.userDisconnect && this.reconnectTries < 8) {
      this.reconnectTries++;
      this.onState('reconnecting', `try ${this.reconnectTries} of 8`);
      await new Promise(r => setTimeout(r, Math.min(1000 * this.reconnectTries, 5000)));
      if (this.userDisconnect) break;
      try { await this._open(); return; } catch (e) { this.log(`Reconnect failed: ${e.message}`, 'err'); }
    }
    this.onState('disconnected', this.userDisconnect ? '' : 'lost connection - tap Connect');
  }

  async disconnect() {
    this.userDisconnect = true;
    if (this.device && this.device.gatt.connected) this.device.gatt.disconnect();
    else this.onState('disconnected');
  }
}
