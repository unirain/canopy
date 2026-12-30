"""Release gates on the raw frame durations from one renderer at a time."""
import math

LIMITS_MS = {"p95": 33, "p99": 100, "max": 200}
FRAMES_PER_RUN = 40


def evaluate_scroll(records, field):
    samples = []
    for record in records:
        scroll = record[field]
        values = scroll.get("frameTimesMs")
        if (not isinstance(values, list) or len(values) != FRAMES_PER_RUN
                or scroll["framesMeasured"] != len(values)
                or scroll["scrollDistancePx"] <= 0
                or any(type(v) not in (float, int) or not math.isfinite(v) or v < 0 for v in values)
                or max(values) <= 0):
            raise ValueError(f"Run {record['run']}: invalid or incomplete {field} frame samples")
        samples.extend(values)

    if not samples:
        raise ValueError(f"No {field} measurements")
    samples.sort()
    # Exact nearest ranks, preserving full precision through the comparison.
    stats = {"samples": len(samples), "max": samples[-1]}
    for percentile in (95, 99):
        rank = (percentile * len(samples) + 99) // 100
        stats[f"p{percentile}"] = samples[rank - 1]
    failures = [f"{field} {key}: {stats[key]} ms > {limit} ms"
                for key, limit in LIMITS_MS.items() if stats[key] > limit]
    return stats, failures
