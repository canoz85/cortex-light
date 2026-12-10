import hashlib
import unicodedata

from knowledge.models import GraphContext, KnowledgeEdge, KnowledgeFragment, KnowledgeNode
from providers.base import KnowledgeProviderError


class StaticKnowledgeProvider:
    def __init__(self) -> None:
        self._nodes = (
            KnowledgeNode(id="ai", label="Artificial Intelligence", description="The study of systems that perform tasks associated with intelligence."),
            KnowledgeNode(id="machine-learning", label="Machine Learning", description="Methods that learn patterns from data."),
            KnowledgeNode(id="supervised-learning", label="Supervised Learning", description="Learning from inputs paired with target outputs."),
            KnowledgeNode(id="reinforcement-learning", label="Reinforcement Learning", description="Learning behavior from rewards through interaction with an environment."),
            KnowledgeNode(id="agent", label="Agent", description="An entity that selects actions in an environment."),
            KnowledgeNode(id="environment", label="Environment", description="The system an agent interacts with."),
            KnowledgeNode(id="reward", label="Reward", description="A numerical signal evaluating an outcome of interaction."),
            KnowledgeNode(id="policy", label="Policy", description="A rule for selecting actions from states or observations."),
        )
        self._edges = (
            KnowledgeEdge(id="ai-ml", sourceId="ai", targetId="machine-learning", label="includes"),
            KnowledgeEdge(id="ml-supervised", sourceId="machine-learning", targetId="supervised-learning", label="includes"),
            KnowledgeEdge(id="ml-rl", sourceId="machine-learning", targetId="reinforcement-learning", label="includes"),
            KnowledgeEdge(id="rl-agent", sourceId="reinforcement-learning", targetId="agent", label="trains an"),
            KnowledgeEdge(id="agent-environment", sourceId="agent", targetId="environment", label="interacts with"),
            KnowledgeEdge(id="environment-reward", sourceId="environment", targetId="reward", label="provides a"),
        )

    async def search(self, query: str) -> KnowledgeFragment:
        term = query.strip().lower()
        return KnowledgeFragment(
            nodes=[node.model_copy() for node in self._nodes if term and term in node.label.lower()],
            edges=[],
        )

    async def expand(self, node_id: str, context: GraphContext | None = None) -> KnowledgeFragment:
        if context is not None and context.anchor.id != node_id:
            raise KnowledgeProviderError("Context anchor does not match requested node", 422)
        if not any(node.id == node_id for node in self._nodes):
            return KnowledgeFragment()
        edges = [edge for edge in self._edges if edge.sourceId == node_id or edge.targetId == node_id]
        node_ids = {node_id}
        for edge in edges:
            node_ids.update((edge.sourceId, edge.targetId))
        return KnowledgeFragment(
            nodes=[node.model_copy() for node in self._nodes if node.id in node_ids],
            edges=[edge.model_copy() for edge in edges],
        )

    async def resolve(self, query: str) -> KnowledgeNode:
        label = query.strip()
        key = " ".join(unicodedata.normalize("NFKC", label).split()).lower()
        if not key:
            raise KnowledgeProviderError("Enter a concept to add", 422)
        for node in self._nodes:
            if " ".join(unicodedata.normalize("NFKC", node.label).split()).lower() == key:
                return node.model_copy()
        # Registered labels have no inferred description or relationships.
        node_id = "requested-" + hashlib.sha256(key.encode("utf-8")).hexdigest()
        node = KnowledgeNode(id=node_id, label=label, description="")
        self._nodes += (node,)
        return node.model_copy()
