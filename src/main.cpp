#include "graph_builder.hpp"
#include "propagator.hpp"
#include "output.hpp"
#include <iostream>
#include <cassert>
#include <fstream>
#include <sstream>
#include <chrono>
#include <string>

using Clock = std::chrono::high_resolution_clock;
using Sec   = std::chrono::duration<double>;

static void runTimed(const char* name, void (*fn)()) {
    auto t0 = Clock::now();
    fn();
    double s = Sec(Clock::now() - t0).count();
    std::cout << "  time: " << s << " s\n";
}

// Writes a minimal synthetic CAIDA-format file and returns its path.
static std::string writeSyntheticCAIDA(const std::string& path) {
    std::ofstream f(path);
    // Comments must be skipped
    f << "# Generated synthetic CAIDA test file\n";
    // ASN 1 (provider) -> ASN 2 (customer): rel = -1
    f << "1|2|-1|bgp\n";
    // ASN 3 (customer) -> ASN 1 (provider): rel = 1
    f << "3|1|1|bgp\n";
    // ASN 2 <-> ASN 4 peers: rel = 0
    f << "2|4|0|bgp\n";
    // ASN 5 isolated provider chain: 5 -> 6 -> 7 (no cycle)
    f << "5|6|-1|bgp\n";
    f << "6|7|-1|bgp\n";
    return path;
}

static std::string writeCyclicCAIDA(const std::string& path) {
    std::ofstream f(path);
    f << "# Cyclic test: 10 -> 11 -> 12 -> 10 (provider chain)\n";
    f << "10|11|-1|bgp\n";  // 10 is provider of 11
    f << "11|12|-1|bgp\n";  // 11 is provider of 12
    f << "12|10|-1|bgp\n";  // 12 is provider of 10  <-- closes cycle
    return path;
}

static void test_node_count() {
    ASGraph g;
    g.add_asn(100);
    g.add_asn(200);
    g.add_asn(100); // duplicate
    assert(g.size() == 2);
    assert(g.index_to_asn[0] == 100);
    assert(g.index_to_asn[1] == 200);
    assert(g.asn_to_index.at(200) == 1);
    std::cout << "PASS test_node_count\n";
}

static void test_parse_relationships() {
    ASGraph g = buildGraph(writeSyntheticCAIDA("/tmp/bgp_test_basic.txt"));

    // Nodes: 1,2,3,4,5,6,7  -> 7 unique ASNs
    assert(g.size() == 7);

    int idx1 = g.asn_to_index.at(1);
    int idx2 = g.asn_to_index.at(2);
    int idx3 = g.asn_to_index.at(3);
    int idx4 = g.asn_to_index.at(4);

    // ASN 1 is provider of ASN 2 (rel=1) and ASN 3 (rel=-1 from 3's side)
    auto contains = [](const std::vector<int>& v, int x) {
        for (int e : v) if (e == x) return true;
        return false;
    };


    const auto& c2 = g.get_provider(idx2);
    const auto& c3 = g.get_provider(idx3);

    // ASN 2 and ASN 3 should have ASN 1 as a provider
    assert(contains(c2, idx1));
    assert(contains(c3, idx1));

    const auto& p1 = g.get_customer(idx1);

    // ASN 1 should have ASN 2 and ASN 3 as customers
    assert(contains(p1, idx2));
    assert(contains(p1, idx3));

    const auto& pe2 = g.get_peer(idx2);
    const auto& pe4 = g.get_peer(idx4);

    // ASN 2 and ASN 4 are peers
    assert(contains(pe2, idx4));
    assert(contains(pe4, idx2));

    std::cout << "PASS test_parse_relationships\n";
}

static void test_no_cycle_acyclic() {
    ASGraph g = buildGraph("/tmp/bgp_test_basic.txt");
    assert(!detectProviderCustomerCycle(g));
    std::cout << "PASS test_no_cycle_acyclic\n";
}

static void test_cycle_detected() {
    ASGraph g = buildGraph(writeCyclicCAIDA("/tmp/bgp_test_cyclic.txt"));
    assert(detectProviderCustomerCycle(g));
    std::cout << "PASS test_cycle_detected\n";
}

static void test_comment_and_blank_skipped() {
    std::ofstream f("/tmp/bgp_test_comments.txt");
    f << "# full comment line\n";
    f << "\n";
    f << "20|21|0|bgp\n";
    f.close();

    ASGraph g = buildGraph("/tmp/bgp_test_comments.txt");
    assert(g.size() == 2);
    std::cout << "PASS test_comment_and_blank_skipped\n";
}

static void test_seed_rib_contains_prefix() {
    ASGraph g;
    int idx = g.add_asn(42);
    g.ASN_to_policy(idx);

    BGP* bgp = g.get_bgp(42);
    assert(bgp != nullptr);
    bgp->seed("10.0.0.0/8", 42);

    const Announcement* entry = bgp->get_rib_entry("10.0.0.0/8");
    assert(entry != nullptr);
    assert(entry->prefix == "10.0.0.0/8");
    assert(entry->from_relationship == Relationship::ORIGIN);
    assert(entry->rov_invalid == false);
    std::cout << "PASS test_seed_rib_contains_prefix\n";
}

static void test_seed_as_path_correct() {
    ASGraph g;
    int idx = g.add_asn(99);
    g.ASN_to_policy(idx);

    BGP* bgp = g.get_bgp(99);
    assert(bgp != nullptr);
    bgp->seed("192.168.0.0/24", 99);

    const Announcement* entry = bgp->get_rib_entry("192.168.0.0/24");
    assert(entry != nullptr);
    assert(entry->AS_path.size() == 1 && entry->AS_path[0] == 99); /* AS-path starts as [origin_asn] */
    assert(entry->next_hop == 99);                                  /* next_hop is the origin ASN */
    std::cout << "PASS test_seed_as_path_correct\n";
}

static void test_rank_simple_dag() {
    // A(0) is provider of B(1), B(1) is provider of C(2)
    // C has no customers -> rank 0, B -> rank 1, A -> rank 2
    ASGraph g;
    int a = g.add_asn(1);
    int b = g.add_asn(2);
    int c = g.add_asn(3);
    g.add_edge(a, b, -1); // a is provider of b
    g.add_edge(b, c, -1); // b is provider of c

    auto ranks = g.compute_rank();
    assert(ranks.size() == 3);

    auto contains = [](const std::vector<int>& v, int x) {
        for (int e : v) if (e == x) return true;
        return false;
    };

    assert(contains(ranks[0], c)); // leaf
    assert(contains(ranks[1], b));
    assert(contains(ranks[2], a));
    std::cout << "PASS test_rank_simple_dag\n";
}

static void test_rank_multi_level() {
    // Diamond: A is provider of B and C; B and C are providers of D
    // D -> rank 0, B and C -> rank 1, A -> rank 2
    ASGraph g;
    int a = g.add_asn(10);
    int b = g.add_asn(20);
    int c = g.add_asn(30);
    int d = g.add_asn(40);
    g.add_edge(a, b, -1);
    g.add_edge(a, c, -1);
    g.add_edge(b, d, -1);
    g.add_edge(c, d, -1);

    auto ranks = g.compute_rank();
    assert(ranks.size() == 3);
    assert(ranks[0].size() == 1 && ranks[0][0] == d);
    assert(ranks[1].size() == 2);
    assert(ranks[2].size() == 1 && ranks[2][0] == a);
    std::cout << "PASS test_rank_multi_level\n";
}

static void test_rov_drops_invalid() {
    // ROV-enabled AS must drop any announcement with rov_invalid == true
    ASGraph g;
    int idx = g.add_asn(1);
    g.ASN_to_rov_policy(idx);

    BGP* bgp = g.get_bgp(1);
    assert(bgp != nullptr);

    Announcement ann;
    ann.prefix = "10.0.0.0/8";
    ann.AS_path = {5};
    ann.next_hop = 5;
    ann.rov_invalid = true;
    bgp->enqueue("10.0.0.0/8", ann, Relationship::CUSTOMER, ann.next_hop);
    bgp->process_queue(1);

    assert(bgp->get_rib_entry("10.0.0.0/8") == nullptr); // dropped
    std::cout << "PASS test_rov_drops_invalid\n";
}

static void test_non_rov_accepts_invalid() {
    // Regular BGP AS must store announcements regardless of rov_invalid flag
    ASGraph g;
    int idx = g.add_asn(2);
    g.ASN_to_policy(idx);

    BGP* bgp = g.get_bgp(2);
    assert(bgp != nullptr);

    Announcement ann;
    ann.prefix = "10.0.0.0/8";
    ann.AS_path = {5};
    ann.next_hop = 5;
    ann.rov_invalid = true;
    bgp->enqueue("10.0.0.0/8", ann, Relationship::CUSTOMER, ann.next_hop);
    bgp->process_queue(2);

    assert(bgp->get_rib_entry("10.0.0.0/8") != nullptr); // accepted
    std::cout << "PASS test_non_rov_accepts_invalid\n";
}

static void test_conflict_relationship() {
    // Same prefix arrives from a PROVIDER and a CUSTOMER — CUSTOMER must win
    ASGraph g;
    int idx = g.add_asn(10);
    g.ASN_to_policy(idx);
    BGP* bgp = g.get_bgp(10);

    Announcement from_prov;
    from_prov.prefix = "1.0.0.0/8";
    from_prov.AS_path = {5};
    from_prov.next_hop = 5;
    bgp->enqueue("1.0.0.0/8", from_prov, Relationship::PROVIDER, from_prov.next_hop);

    Announcement from_cust;
    from_cust.prefix = "1.0.0.0/8";
    from_cust.AS_path = {7};
    from_cust.next_hop = 7;
    bgp->enqueue("1.0.0.0/8", from_cust, Relationship::CUSTOMER, from_cust.next_hop);

    bgp->process_queue(10);

    const Announcement* entry = bgp->get_rib_entry("1.0.0.0/8");
    assert(entry != nullptr);
    assert(entry->from_relationship == Relationship::CUSTOMER); // customer beats provider
    std::cout << "PASS test_conflict_relationship\n";
}

static void test_conflict_path_length() {
    // Same relationship, shorter AS-path wins
    ASGraph g;
    int idx = g.add_asn(10);
    g.ASN_to_policy(idx);
    BGP* bgp = g.get_bgp(10);

    Announcement long_path;
    long_path.prefix = "2.0.0.0/8";
    long_path.AS_path = {3, 4, 5}; // length 3 (becomes 4 after append)
    long_path.next_hop = 3;
    bgp->enqueue("2.0.0.0/8", long_path, Relationship::CUSTOMER, long_path.next_hop);

    Announcement short_path;
    short_path.prefix = "2.0.0.0/8";
    short_path.AS_path = {7}; // length 1 (becomes 2 after append)
    short_path.next_hop = 7;
    bgp->enqueue("2.0.0.0/8", short_path, Relationship::CUSTOMER, short_path.next_hop);

    bgp->process_queue(10);

    const Announcement* entry = bgp->get_rib_entry("2.0.0.0/8");
    assert(entry != nullptr);
    assert(entry->next_hop == 7); // short path came from next_hop 7
    assert(entry->AS_path.size() == 2); // {10, 7} after prepend
    std::cout << "PASS test_conflict_path_length\n";
}

static void test_conflict_next_hop() {
    // Same relationship and path length — lowest next_hop wins
    ASGraph g;
    int idx = g.add_asn(10);
    g.ASN_to_policy(idx);
    BGP* bgp = g.get_bgp(10);

    Announcement ann_high;
    ann_high.prefix = "3.0.0.0/8";
    ann_high.AS_path = {99};
    ann_high.next_hop = 99;
    bgp->enqueue("3.0.0.0/8", ann_high, Relationship::PEER, ann_high.next_hop);

    Announcement ann_low;
    ann_low.prefix = "3.0.0.0/8";
    ann_low.AS_path = {1};
    ann_low.next_hop = 1;
    bgp->enqueue("3.0.0.0/8", ann_low, Relationship::PEER, ann_low.next_hop);

    bgp->process_queue(10);

    const Announcement* entry = bgp->get_rib_entry("3.0.0.0/8");
    assert(entry != nullptr);
    assert(entry->next_hop == 1); // lower next_hop wins
    std::cout << "PASS test_conflict_next_hop\n";
}

static void test_reverse_mapping() {
    ASGraph g = buildGraph("/tmp/bgp_test_basic.txt");
    for (int i = 0; i < g.size(); ++i) {
        int asn = g.index_to_asn[i];
        assert(g.asn_to_index.at(asn) == i);
    }
    std::cout << "PASS test_reverse_mapping\n";
}

static void run_simulation(const std::string& caida_file,
                           const std::string& anns_file,
                           const std::string& rov_file,
                           const std::string& out_file) {
    auto t0 = Clock::now();
    auto g = buildGraph(caida_file);
    std::cout << "Graph built: " << g.size() << " ASes in "
              << Sec(Clock::now() - t0).count() << " s\n";

    if (detectProviderCustomerCycle(g))
        std::cout << "WARNING: provider/customer cycle detected\n";

    load_rov_asns(g, rov_file);
    load_announcements(g, anns_file);

    t0 = Clock::now();
    propagate(g);
    std::cout << "Propagation done in " << Sec(Clock::now() - t0).count() << " s\n";

    write_ribs_csv(g, out_file);
    std::cout << "RIBs written to " << out_file << "\n";
}

int main(int argc, char* argv[]) {
    // Usage: ./a.out [caida_file anns_file rov_asns_file output_file]
    // With no args: run unit tests then simulate with default input/ files.
    if (argc == 5) {
        run_simulation(argv[1], argv[2], argv[3], argv[4]);
        return 0;
    }

    std::cout << "=== BGP Graph Builder Tests ===\n";

    runTimed("test_node_count",               test_node_count);
    runTimed("test_parse_relationships",      test_parse_relationships);
    runTimed("test_no_cycle_acyclic",         test_no_cycle_acyclic);
    runTimed("test_cycle_detected",           test_cycle_detected);
    runTimed("test_comment_and_blank_skipped",test_comment_and_blank_skipped);
    runTimed("test_seed_rib_contains_prefix", test_seed_rib_contains_prefix);
    runTimed("test_seed_as_path_correct",     test_seed_as_path_correct);
    runTimed("test_rov_drops_invalid",        test_rov_drops_invalid);
    runTimed("test_non_rov_accepts_invalid",  test_non_rov_accepts_invalid);
    runTimed("test_conflict_relationship",    test_conflict_relationship);
    runTimed("test_conflict_path_length",     test_conflict_path_length);
    runTimed("test_conflict_next_hop",        test_conflict_next_hop);
    runTimed("test_reverse_mapping",          test_reverse_mapping);
    runTimed("test_rank_simple_dag",          test_rank_simple_dag);
    runTimed("test_rank_multi_level",         test_rank_multi_level);

    std::cout << "=== All tests passed ===\n\n";

    run_simulation("input/CAIDA.txt", "input/anns.csv", "input/rov_asns.csv", "ribs.csv");
    return 0;
}
