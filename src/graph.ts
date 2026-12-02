export type NodeVisual = {
  x: number
  y: number
  radius: number
  phase: number
  speed: number
}

export type GraphNode = {
  id: string
  label: string
  description: string
  visual: NodeVisual
}

export type GraphEdge = {
  id: string
  sourceId: string
  targetId: string
  label: string
}

export type Graph = {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export const graph: Graph = {
  nodes: [
    { id: 'node-1', label: 'Machine Learning', description: 'Methods that learn patterns from data.', visual: { x: 180, y: 350, radius: 2.1, phase: 0.2, speed: 0.7 } },
    { id: 'node-2', label: 'Neural Networks', description: 'Models composed of interconnected computational units.', visual: { x: 300, y: 570, radius: 2.8, phase: 1.8, speed: 0.8 } },
    { id: 'node-3', label: 'Supervised Learning', description: 'Learning from examples paired with target outputs.', visual: { x: 370, y: 270, radius: 1.7, phase: 3.1, speed: 0.65 } },
    { id: 'node-4', label: 'Deep Learning', description: 'Machine learning using neural networks with multiple layers.', visual: { x: 480, y: 450, radius: 3.5, phase: 0.9, speed: 0.6 } },
    { id: 'node-5', label: 'Backpropagation', description: 'An algorithm for computing gradients through a neural network.', visual: { x: 550, y: 720, radius: 1.8, phase: 2.3, speed: 0.75 } },
    { id: 'node-6', label: 'Classification', description: 'Predicting a category for an input.', visual: { x: 640, y: 250, radius: 2.3, phase: 4.1, speed: 0.7 } },
    { id: 'node-7', label: 'Gradient Descent', description: 'An optimization method that updates parameters using gradients.', visual: { x: 700, y: 540, radius: 2.6, phase: 5.2, speed: 0.65 } },
    { id: 'node-8', label: 'Loss Function', description: 'A function that measures error for optimization.', visual: { x: 830, y: 370, radius: 1.6, phase: 3.7, speed: 0.8 } },
    { id: 'node-9', label: 'Gradients', description: 'Derivatives that describe how a function changes with its inputs.', visual: { x: 800, y: 730, radius: 1.8, phase: 1.4, speed: 0.7 } },
  ],
  edges: [
    { id: 'edge-1-2', sourceId: 'node-1', targetId: 'node-2', label: 'includes' },
    { id: 'edge-1-3', sourceId: 'node-1', targetId: 'node-3', label: 'includes' },
    { id: 'edge-2-3', sourceId: 'node-2', targetId: 'node-3', label: 'can be trained with' },
    { id: 'edge-2-4', sourceId: 'node-2', targetId: 'node-4', label: 'underlie' },
    { id: 'edge-2-5', sourceId: 'node-2', targetId: 'node-5', label: 'can be trained using' },
    { id: 'edge-3-4', sourceId: 'node-3', targetId: 'node-4', label: 'can train models in' },
    { id: 'edge-3-6', sourceId: 'node-3', targetId: 'node-6', label: 'can be used for' },
    { id: 'edge-4-5', sourceId: 'node-4', targetId: 'node-5', label: 'often uses' },
    { id: 'edge-4-6', sourceId: 'node-4', targetId: 'node-6', label: 'can perform' },
    { id: 'edge-4-7', sourceId: 'node-4', targetId: 'node-7', label: 'often uses' },
    { id: 'edge-5-7', sourceId: 'node-5', targetId: 'node-7', label: 'supplies gradients for' },
    { id: 'edge-5-9', sourceId: 'node-5', targetId: 'node-9', label: 'computes' },
    { id: 'edge-6-7', sourceId: 'node-6', targetId: 'node-7', label: 'models can be optimized with' },
    { id: 'edge-6-8', sourceId: 'node-6', targetId: 'node-8', label: 'models can be trained with' },
    { id: 'edge-7-8', sourceId: 'node-7', targetId: 'node-8', label: 'minimizes' },
    { id: 'edge-7-9', sourceId: 'node-7', targetId: 'node-9', label: 'uses' },
  ],
}
