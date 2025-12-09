import config from '../../util/constants.js'
class ContextManger {
  constructor(sio) {
    this.context = [];
    // example context: [{ state : 'Piero te dio un golpe', time: mew Date() , hour12: '3:45 pm' }]
    this.sio = sio;
  }

  setSio(sio) {
    this.sio = sio;
  }

  get() {
    return this.context;
  }

  set(item,toEmit=true) {
    this.context.push(item);
    item.hour12 = this.getCurrentTime12(item.time);
    item.time = item.time.getTime();
    if (toEmit) {
      this.sio.custom_emit('mc_context_update', item);
    }
  }

  clear_context(){
    this.context = this.context.slice(-config.CLEAR_CONTEXT_N);
  }

  getCurrentTime12(date) {
    console.log(date)
    let h = date.getHours();
    let m = date.getMinutes();
    const ampm = h >= 12 ? "pm" : "am";

    h = h % 12 || 12;
    m = m.toString().padStart(2, "0");

    return `${h}:${m} ${ampm}`;
  }

  orderContextByTime() {
    const last = this.context.slice(0, 15);
    console.log(last)
    last.sort((a, b) => b.time - a.time);

    for (let i = 0; i < last.length; i++) {
      if (typeof last[i].time === 'number') {
        continue;
      }
      last[i].hour12 = this.getCurrentTime12(last[i].time);
      last[i].time = last[i].time.getTime();
    }

    return last;
  }

  getContextSummary() {
    return this.orderContextByTime();
  }

}

export default ContextManger;