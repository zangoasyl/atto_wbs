// Reicht den Modulen unter app/ den Zustand, den start() in main.js hält, als lebende Zugriffe: Ein Modul
// liest und schreibt über sein Zustandsobjekt die Variable selbst – nie die Kopie eines Werts vom Zeitpunkt
// seiner Erzeugung. (Die Steuerung gibt es erst nach dem Laden, die Sicht entsteht mit jeder Zeichnung neu.)
//
//   const live = createLive({
//     controller: [() => controller],                        // nur lesbar
//     menu: [() => menu, (value) => { menu = value; }],      // auch schreibbar
//   });
//   createMenus({ state: live(['controller'], ['menu']) });  // liest controller, liest und schreibt menu
//
// Was ein Modul braucht, nennt main.js beim Verdrahten ausdrücklich. Greift das Modul auf etwas anderes zu
// oder schreibt es, was es nur lesen darf, gibt es einen Fehler statt eines stillen „undefined“.

// Fängt Zugriffe auf Namen ab, die einem Modul nicht gereicht wurden. Steht als Prototyp hinter jedem
// Zustandsobjekt: Die gereichten Namen sind dessen eigene Eigenschaften und kommen hier nie an.
const unknown = new Proxy(Object.create(null), {
  get(target, name) {
    if (typeof name === 'symbol') return undefined;
    throw new ReferenceError(`Zustand „${name}“ ist diesem Modul nicht gereicht`);
  },
  set(target, name) {
    throw new ReferenceError(`Zustand „${String(name)}“ ist diesem Modul nicht gereicht`);
  },
});

// cells: { name: [lesen(), schreiben(wert)?] } → live(read, write = []) → Zustandsobjekt
export function createLive(cells) {
  return function live(read, write = []) {
    const state = Object.create(unknown);
    for (const name of [...read, ...write]) {
      if (!Object.hasOwn(cells, name)) throw new ReferenceError(`Zustand „${name}“ gibt es nicht`);
      const [get, set] = cells[name];
      const writable = write.includes(name);
      if (writable && !set) throw new ReferenceError(`Zustand „${name}“ lässt sich nicht schreiben`);
      Object.defineProperty(state, name, { enumerable: true, get, set: writable ? set : undefined });
    }
    return Object.freeze(state);
  };
}
