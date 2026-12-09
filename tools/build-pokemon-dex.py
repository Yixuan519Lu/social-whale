"""Rebuild the offline quiz facts from a pinned PokéAPI CSV revision."""
from collections import Counter
import csv
import io
import json
from pathlib import Path
from urllib.request import urlopen

REVISION = "5787c890a4d0650e4c624bf1d17e5e7286b4500c"
BASE = f"https://raw.githubusercontent.com/PokeAPI/pokeapi/{REVISION}/"
OUT = Path(__file__).resolve().parents[1] / "lib" / "data"


# Family tags identify species by the root of the evolution tree (National Dex IDs).
STARTERS = {1, 4, 7, 152, 155, 158, 252, 255, 258, 387, 390, 393, 495, 498, 501,
            650, 653, 656, 722, 725, 728, 810, 813, 816, 906, 909, 912}
LATE_BLOOMERS = {147, 246, 371, 374, 443, 633, 704, 782, 885, 996}
FOSSILS = {138, 140, 142, 345, 347, 408, 410, 564, 566, 696, 698, 880, 881, 882, 883}


def species_tags(row, root, branching):
    tags = []
    for label, roots in [("最初的伙伴", STARTERS), ("大器晚成", LATE_BLOOMERS),
                         ("化石宝可梦", FOSSILS), ("伊布家族", {133}), ("分支进化家族", branching)]:
        if root in roots:
            tags.append(label)
    for label, flag in [("幼年宝可梦", "is_baby"), ("传说的宝可梦", "is_legendary"), ("幻之宝可梦", "is_mythical")]:
        if row[flag] == "1":
            tags.append(label)
    return tags


def download(file):
    with urlopen(BASE + file, timeout=45) as response:
        return response.read().decode("utf-8-sig")


def rows(table):
    return csv.DictReader(io.StringIO(download(f"data/v2/csv/{table}.csv")))


def names(table, key, languages):
    result = {}
    for row in rows(table):
        if int(row["local_language_id"]) in languages:
            result.setdefault(int(row[key]), {})[int(row["local_language_id"])] = row["name"]
    return result


def build():
    species = names("pokemon_species_names", "pokemon_species_id", {4, 9, 12})
    types = names("type_names", "type_id", {12})
    forms = {int(r["species_id"]): int(r["id"]) for r in rows("pokemon") if r["is_default"] == "1"}
    species_rows = sorted(rows("pokemon_species"), key=lambda r: int(r["id"]))
    parents = {int(r["id"]): int(r["evolves_from_species_id"] or 0) for r in species_rows}

    def family(sid):
        while parents[sid]:
            sid = parents[sid]
        return sid

    branching = {family(sid) for sid, count in Counter(parents.values()).items() if sid and count > 1}
    typing, stats = {}, {}
    for row in rows("pokemon_types"):
        typing.setdefault(int(row["pokemon_id"]), {})[int(row["slot"])] = types[int(row["type_id"])][12]
    for row in rows("pokemon_stats"):
        stats.setdefault(int(row["pokemon_id"]), {})[int(row["stat_id"])] = int(row["base_stat"])
    records = []
    for row in species_rows:
        sid = int(row["id"])
        form, local = forms[sid], species[sid]
        slots, values = typing[form], stats[form]
        assert len(slots) in (1, 2) and set(values) == set(range(1, 7))
        records.append([sid, local[12], local[4], local[9], int(row["generation_id"]),
                        [slots[k] for k in sorted(slots)], [values[k] for k in range(1, 7)],
                        species_tags(row, family(sid), branching)])
    license_text = download("LICENSE.md")
    OUT.mkdir(exist_ok=True)
    # Keep one species per line so future data updates can be reviewed.
    encoded = [json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in records]
    (OUT / "pokemon-dex.json").write_text("[\n" + ",\n".join(encoded) + "\n]\n", encoding="utf-8", newline="\n")
    (OUT / "POKEAPI-LICENSE.md").write_text(license_text, encoding="utf-8", newline="\n")
    print(f"{len(records)} species, ending at #{records[-1][0]}")


if __name__ == "__main__":
    build()
