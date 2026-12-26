// Wie Knoten und Projekte in Hinweisen, Menüs, Rückfragen und im Export heißen. Reine Funktionen.

// Ein Projekt mit seinem Namen, ein Ticket mit Nummer (sobald es eine hat) und Betreff.
export const titleOf = (node) => (node.kind === 'project'
  ? node.data.name
  : `${node.data.id == null ? '' : `#${node.data.id} `}${node.data.subject || ''}`);

// Der Name des Projekts mit dieser Nummer – leer, wenn die Karte es nicht kennt. payload: die Kartendaten.
export const projectName = (payload, id) => payload.projects.find((project) => project.id === id)?.name ?? '';
