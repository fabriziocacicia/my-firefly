from hypothesis import given, strategies as st

from app.models.tag import Tag, TagImplication
from app.services.taxonomy import (
    build_implication_map,
    expand_tag_ids,
    expand_tags_ordered,
    get_descendant_tag_ids,
    prune_redundant_ancestor_tag_ids,
    would_create_cycle,
)

NODE_IDS = list(range(1, 13))

_any_edges_strategy = st.lists(
    st.tuples(
        st.sampled_from(NODE_IDS),
        st.sampled_from(NODE_IDS),
    ),
    max_size=30,
)


@st.composite
def _dag_strategy(draw: st.DrawFn) -> dict[int, set[int]]:
    order = draw(st.permutations(NODE_IDS))
    edges: list[TagImplication] = []
    for i in range(len(order)):
        for j in range(i + 1, len(order)):
            if draw(st.booleans()):
                edges.append(TagImplication(child_tag_id=order[i], parent_tag_id=order[j]))
    return build_implication_map(edges)


@st.composite
def _any_graph_strategy(draw: st.DrawFn) -> dict[int, set[int]]:
    raw_edges = draw(_any_edges_strategy)
    return build_implication_map(
        [TagImplication(child_tag_id=c, parent_tag_id=p) for c, p in raw_edges]
    )


@given(edges=_any_edges_strategy, data=st.data())
def test_build_implication_map_order_and_duplicate_invariance(
    edges: list[tuple[int, int]], data: st.DataObject
) -> None:
    imps = [TagImplication(child_tag_id=c, parent_tag_id=p) for c, p in edges]
    duplicated = imps + imps
    shuffled = list(data.draw(st.permutations(duplicated)))
    assert build_implication_map(imps) == build_implication_map(duplicated)
    assert build_implication_map(imps) == build_implication_map(shuffled)


@given(
    graph=_any_graph_strategy(),
    seed_a=st.lists(st.sampled_from(NODE_IDS), max_size=8),
    seed_b=st.lists(st.sampled_from(NODE_IDS), max_size=8),
)
def test_closure_axioms_and_termination_on_arbitrary_graphs(
    graph: dict[int, set[int]], seed_a: list[int], seed_b: list[int]
) -> None:
    set_a = set(seed_a)
    set_b = set(seed_b)

    expanded_a = expand_tag_ids(set_a, graph)
    expanded_union = expand_tag_ids(set_a | set_b, graph)

    # Extensivity
    assert set_a <= expanded_a
    # Monotonicity
    assert expanded_a <= expanded_union
    # Idempotency
    assert expand_tag_ids(expanded_a, graph) == expanded_a

    # Traversal functions always terminate on cyclic graphs
    for node in NODE_IDS:
        assert node in get_descendant_tag_ids(node, graph)
        would_create_cycle(node, NODE_IDS[0], graph)
    prune_redundant_ancestor_tag_ids(seed_a, graph)


@given(
    graph=_any_graph_strategy(),
    a=st.sampled_from(NODE_IDS),
    b=st.sampled_from(NODE_IDS),
)
def test_ancestor_descendant_duality(
    graph: dict[int, set[int]], a: int, b: int
) -> None:
    assert (b in expand_tag_ids([a], graph)) == (a in get_descendant_tag_ids(b, graph))


@given(
    dag=_dag_strategy(),
    child=st.sampled_from(NODE_IDS),
    parent=st.sampled_from(NODE_IDS),
)
def test_would_create_cycle_soundness_on_dags(
    dag: dict[int, set[int]], child: int, parent: int
) -> None:
    expected_cycle = (child == parent) or (child in expand_tag_ids([parent], dag))
    assert would_create_cycle(child, parent, dag) == expected_cycle

    if not expected_cycle:
        extended = {k: set(v) for k, v in dag.items()}
        extended.setdefault(child, set()).add(parent)
        # Resulting graph remains acyclic: no node can reach itself in >= 1 step
        for node in NODE_IDS:
            reachable_from_parents = expand_tag_ids(extended.get(node, set()), extended)
            assert node not in reachable_from_parents


@given(
    dag=_dag_strategy(),
    raw_ids=st.lists(st.sampled_from(NODE_IDS), max_size=12),
)
def test_prune_redundant_ancestor_tag_ids_invariants_on_dags(
    dag: dict[int, set[int]], raw_ids: list[int]
) -> None:
    pruned = prune_redundant_ancestor_tag_ids(raw_ids, dag)
    deduped = list(dict.fromkeys(raw_ids))

    # Duplicate-free order-preserving subsequence
    assert len(pruned) == len(set(pruned))
    it = iter(deduped)
    assert all(item in it for item in pruned)

    # Preserves transitive closure
    assert expand_tag_ids(pruned, dag) == expand_tag_ids(raw_ids, dag)
    # Idempotent
    assert prune_redundant_ancestor_tag_ids(pruned, dag) == pruned

    # No kept tag is a strict ancestor of another kept tag
    kept_set = set(pruned)
    for tid in pruned:
        strict_ancestors = expand_tag_ids(dag.get(tid, set()), dag) - {tid}
        assert not (strict_ancestors & kept_set)


@given(
    graph=_any_graph_strategy(),
    direct_ids=st.lists(st.sampled_from(NODE_IDS), max_size=10),
    names=st.lists(
        st.text(alphabet="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ ", min_size=1, max_size=10),
        min_size=len(NODE_IDS),
        max_size=len(NODE_IDS),
    ),
)
def test_expand_tags_ordered_invariants(
    graph: dict[int, set[int]], direct_ids: list[int], names: list[str]
) -> None:
    all_tags = {
        nid: Tag(id=nid, name=names[idx]) for idx, nid in enumerate(NODE_IDS)
    }
    direct_tags = [all_tags[nid] for nid in direct_ids]
    ordered = expand_tags_ordered(direct_tags, all_tags, graph)
    ordered_ids = [t.id for t in ordered]

    # Duplicate-free
    assert len(ordered_ids) == len(set(ordered_ids))

    # Matches transitive closure restricted to available tags
    expected_ids = expand_tag_ids(direct_ids, graph) & set(all_tags.keys())
    assert set(ordered_ids) == expected_ids

    # Direct tags appear first in original deduplicated order
    deduped_direct = list(dict.fromkeys(direct_ids))
    assert ordered_ids[: len(deduped_direct)] == deduped_direct

    # Implied tags follow sorted alphabetically (case-insensitive)
    implied_names = [t.name.lower() for t in ordered[len(deduped_direct) :]]
    assert implied_names == sorted(implied_names)
