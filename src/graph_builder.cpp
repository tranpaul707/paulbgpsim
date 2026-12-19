#include "graph_builder.hpp"
#include <fstream>
#include <sstream>
#include <stdexcept>

ASGraph buildGraph(const std::string& filepath) {
    std::ifstream file(filepath);
    if (!file)
        throw std::runtime_error("Cannot open CAIDA file: " + filepath);

    ASGraph g;
    g.reserve(150000);
    std::string line;
    bool firstLine = true;
    while (std::getline(file, line)) {
        if (firstLine) {
            // Strip UTF-8 BOM if present
            if (line.size() >= 3 &&
                (unsigned char)line[0] == 0xEF &&
                (unsigned char)line[1] == 0xBB &&
                (unsigned char)line[2] == 0xBF)
                line.erase(0, 3);
            firstLine = false;
        }

        if (line.empty() || line[0] == '#')
            continue;

        std::string ASNode1, ASNode2, Rel, Type;
        std::stringstream iss(line);

        std::getline(iss, ASNode1, '|');
        std::getline(iss, ASNode2, '|');
        std::getline(iss, Rel, '|');
        std::getline(iss, Type, '\0');

        try {
            int idx1 = g.add_asn(std::stoi(ASNode1));
            int idx2 = g.add_asn(std::stoi(ASNode2));
            g.add_edge(idx1, idx2, std::stoi(Rel));
            g.ASN_to_policy_if_absent(idx1);
            g.ASN_to_policy_if_absent(idx2);
        } catch (const std::exception&) {
            continue;
        }
    }

    return g;
}

// Reads anns.csv (asn,prefix[,rov_invalid]) and seeds each origin AS.
// Handles both comma and tab delimiters; rov_invalid column is optional.
void load_announcements(ASGraph& g, const std::string& filepath) {
    std::ifstream file(filepath);
    if (!file)
        throw std::runtime_error("Cannot open announcements file: " + filepath);

    std::string line;
    bool firstLine = true;
    char delim = ',';
    while (std::getline(file, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back(); // strip Windows CRLF
        if (firstLine) {
            if (line.size() >= 3 &&
                (unsigned char)line[0] == 0xEF &&
                (unsigned char)line[1] == 0xBB &&
                (unsigned char)line[2] == 0xBF)
                line.erase(0, 3);
            firstLine = false;
            delim = (line.find(',') != std::string::npos) ? ',' : '\t';
            // Skip header row (any line whose first field is non-numeric)
            std::string first_field;
            std::istringstream probe(line);
            std::getline(probe, first_field, delim);
            try { std::stoi(first_field); } catch (...) { continue; }
        }
        if (line.empty() || line[0] == '#') continue;

        std::istringstream ss(line);
        std::string col_asn, col_prefix, col_rov;
        std::getline(ss, col_asn,    delim);
        std::getline(ss, col_prefix, delim);
        std::getline(ss, col_rov,    delim);

        int asn;
        try { asn = std::stoi(col_asn); } catch (...) { continue; }
        if (col_prefix.empty()) continue;

        std::string rov_lower = col_rov;
        for (char& c : rov_lower) c = (char)std::tolower((unsigned char)c);
        bool rov_invalid = (rov_lower == "true" || rov_lower == "1");

        if (!g.asn_to_index.count(asn)) continue; // ASN not in topology
        int idx = g.asn_to_index.at(asn);
        g.ASN_to_policy_if_absent(idx); // preserve ROV policy if already assigned
        if (BGP* bgp = g.get_bgp(asn))
            bgp->seed(col_prefix, asn, rov_invalid);
    }
}

// Reads rov_asns.csv (one ASN per row, optional header) and assigns ROV policy to each.
void load_rov_asns(ASGraph& g, const std::string& filepath) {
    std::ifstream file(filepath);
    if (!file)
        throw std::runtime_error("Cannot open ROV ASNs file: " + filepath);

    std::string line;
    bool firstLine = true;
    while (std::getline(file, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (firstLine) {
            if (line.size() >= 3 &&
                (unsigned char)line[0] == 0xEF &&
                (unsigned char)line[1] == 0xBB &&
                (unsigned char)line[2] == 0xBF)
                line.erase(0, 3);
            firstLine = false;
            if (line.rfind("asn", 0) == 0) continue;
        }
        if (line.empty() || line[0] == '#') continue;

        int asn;
        try { asn = std::stoi(line); } catch (...) { continue; }

        if (!g.asn_to_index.count(asn)) continue;
        int idx = g.asn_to_index.at(asn);
        g.ASN_to_rov_policy(idx);
    }
}

// DFS-based cycle detection on the provider/customer directed graph.
// Edge direction: node -> providers (traversing upward through the hierarchy).
bool detectProviderCustomerCycle(const ASGraph& g) {
    int n = g.size();
    // 0 = unvisited, 1 = in-stack, 2 = done
    std::vector<uint8_t> state(n, 0);

    for (int start = 0; start < n; ++start) {
        if (state[start] != 0) continue;

        // Iterative DFS with explicit call stack: (node, edge_index)
        std::vector<std::pair<int,int>> callStack;
        callStack.reserve(256);
        callStack.emplace_back(start, 0);
        state[start] = 1;

        while (!callStack.empty()) {
            auto& [node, idx] = callStack.back();
            const auto& provs = g.get_provider(node);

            if (idx < static_cast<int>(provs.size())) {
                int next = provs[idx++];
                if (state[next] == 1) return true;  // back edge = cycle
                if (state[next] == 0) {
                    state[next] = 1;
                    callStack.emplace_back(next, 0);
                }
            } else {
                state[node] = 2;
                callStack.pop_back();
            }
        }
    }

    return false;
}
