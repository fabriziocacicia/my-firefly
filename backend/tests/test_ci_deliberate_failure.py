def test_ci_rejects_failing_backend_test():
    assert 1 == 2, "Deliberate failure: CI must fail on this branch. Do not merge."
