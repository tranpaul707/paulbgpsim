#include "output.hpp"
#include <fstream>
#include <stdexcept>
#include <vector>
#include <algorithm>

static std::string format_as_path(const std::vector<int>& path) {
    std::string result = "(";
    for (int i = (int)path.size() - 1; i >= 0; i--) {
        if (i < (int)path.size() - 1) result += ", ";
        result += std::to_string(path[i]);
    }
    if (path.size() == 1) result += ',';
    result += ')';
    return result;
}

void write_ribs_csv(const ASGraph& g, const std::string& filepath) {
    std::ofstream out(filepath);
    if (!out)
        throw std::runtime_error("Cannot open output file: " + filepath);

    /* Collect all rows first so they can be sorted for deterministic output */
    struct Row {
        int asn;
        std::string prefix;
        std::string as_path;
    };
    std::vector<Row> rows;

    for (int idx = 0; idx < g.size(); idx++) {
        int asn = g.index_to_asn[idx];
        const BGP* bgp = g.get_bgp(asn);
        if (!bgp) continue;
        for (const auto& [prefix, ann] : bgp->get_local_rib())
            rows.push_back({asn, prefix, format_as_path(ann.AS_path)});
    }

    /* Sort by ASN then prefix so output is stable across runs */
    std::sort(rows.begin(), rows.end(), [](const Row& a, const Row& b) {
        if (a.asn != b.asn) return a.asn < b.asn;
        return a.prefix < b.prefix;
    });

    out << "asn,prefix,as_path\n";
    for (const auto& row : rows)
        out << row.asn << ',' << row.prefix << ',' << '"' << row.as_path << '"' << '\n';
}
