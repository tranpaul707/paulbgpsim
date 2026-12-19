#pragma once
#include <vector>
#include <unordered_map>
#include <string>
#include <memory>
#include <queue>
#include <algorithm>

enum class Relationship {
    ORIGIN,
    PROVIDER,
    CUSTOMER,
    PEER
};

struct Announcement { /* Teaches ASN who owns the prefix, how to reach it, and the path for it */
    std::string prefix;        /* The IP address belonging to ASN node */
    std::vector<int> AS_path;  /* The entire list of nodes this annoucement has passed through */
    int next_hop;              /* The node the announcement came from, prev node */
    Relationship from_relationship; /* The relationship to the node the announcement came from, prev node */
    bool rov_invalid = false;  /* True if the announcement fails ROV validation */
};

/* Returns numeric priority for a relationship — higher value wins */
inline int rel_priority(Relationship r) {
    switch (r) {
        case Relationship::CUSTOMER: return 3;
        case Relationship::PEER:     return 2;
        case Relationship::PROVIDER: return 1;
        default:                     return 0; /* ORIGIN */
    }
}

/* Returns true if candidate beats current: relationship > path length > lowest next_hop */
inline bool is_better_than(const Announcement& candidate, const Announcement& current) {
    int cp = rel_priority(candidate.from_relationship);
    int cur = rel_priority(current.from_relationship);
    if (cp != cur) return cp > cur;
    if (candidate.AS_path.size() != current.AS_path.size())
        return candidate.AS_path.size() < current.AS_path.size();
    return candidate.next_hop < current.next_hop;
}

class Policy {
public:
    virtual ~Policy() = 0;
};
inline Policy::~Policy() {}

class BGP : public Policy {
    std::unordered_map<std::string, Announcement> local_rib;           /* AS final routing table, best Announcement chosen */
    std::unordered_map<std::string, std::vector<Announcement>> received_queue; /* AS temp queue for all current announcements for given IP address */
public:
    void seed(const std::string& prefix, int origin_asn, bool rov_invalid = false) { /* Seeds the local RIB with the origin announcement */
        Announcement a;
        a.prefix = prefix;
        a.AS_path = {origin_asn};
        a.next_hop = origin_asn;
        a.from_relationship = Relationship::ORIGIN;
        a.rov_invalid = rov_invalid;
        local_rib[prefix] = std::move(a);
    }

    virtual void enqueue(const std::string& prefix, Announcement ann, Relationship from_rel, int next_hop_asn) { /* Stores incoming announcement in received_queue; sets relationship and next_hop in one copy */
        ann.from_relationship = from_rel;
        ann.next_hop = next_hop_asn;
        received_queue[prefix].push_back(std::move(ann));
    }

    void process_queue(int my_asn) { /* Processes received_queue into local RIB with conflict resolution, then clears queue */
        for (auto& [prefix, anns] : received_queue) {
            for (auto& ann : anns) {
                /* BGP loop prevention: drop if this AS already appears in the path */
                if (std::find(ann.AS_path.begin(), ann.AS_path.end(), my_asn) != ann.AS_path.end())
                    continue;
                ann.AS_path.push_back(my_asn); /* Append this AS — path stored oldest-first, reversed on output */
                auto it = local_rib.find(prefix);
                if (it == local_rib.end() || is_better_than(ann, it->second))
                    local_rib[prefix] = ann; /* Only store if better than current entry */
            }
        }
        received_queue.clear(); /* Clear queue after processing */
    }

    const Announcement* get_rib_entry(const std::string& prefix) const { /* Returns the RIB entry for a given prefix, or nullptr if not found */
        auto it = local_rib.find(prefix);
        if (it == local_rib.end()) return nullptr;
        return &it->second;
    }

    const std::unordered_map<std::string, Announcement>& get_local_rib() const { /* Returns the full local RIB for iteration */
        return local_rib;
    }
};

class ROV : public BGP {
public:
    void enqueue(const std::string& prefix, Announcement ann, Relationship from_rel, int next_hop_asn) override { /* ROV: silently drop announcements that fail origin validation */
        if (ann.rov_invalid) return;
        BGP::enqueue(prefix, std::move(ann), from_rel, next_hop_asn);
    }
};

struct ASGraph {
    private:
        std::vector<std::vector<int>> providers_; /* the providers given ith customer */
        std::vector<std::vector<int>> customers_; /* the customers given ith provider */
        std::vector<std::vector<int>> peers_;     /* Nodes that share edges but aren't providers or customers */
        std::unordered_map<int, std::unique_ptr<Policy>> policies_; /* Each ASN Node points to a policy */
    public:
        /* Constructor */
        ASGraph() = default;
        /* Destructor not needed, vector handles its own dynamic memory */

        /* Public Methods for Vector Usage */
        int add_asn(int asn) {
            auto it = asn_to_index.find(asn);
            if (it != asn_to_index.end())
                return it->second;

            int idx = asn_to_index.size();
            asn_to_index[asn] = idx;
            index_to_asn.push_back(asn);

            providers_.push_back({});
            customers_.push_back({});
            peers_.push_back({});

            return idx;
        }

        void add_edge(int u, int v, int rel) {
            if (rel == -1) {
                /* CAIDA convention: rel=-1 means u is provider of v */
                customers_[u].push_back(v);
                providers_[v].push_back(u);
            } else if (rel == 1) {
                /* CAIDA convention: rel=1 means u is customer of v */
                providers_[u].push_back(v);
                customers_[v].push_back(u);
            } else if (rel == 0) {
                peers_[u].push_back(v);
                peers_[v].push_back(u);
            }
        }

        void reserve(size_t n) {
            providers_.reserve(n);
            customers_.reserve(n);
            peers_.reserve(n);
        }

        int size() const { return providers_.size(); }

        const std::vector<int>& get_provider(int node) const { return providers_[node]; }
        const std::vector<int>& get_customer(int node) const { return customers_[node]; }
        const std::vector<int>& get_peer(int node) const { return peers_[node]; }

        void ASN_to_policy(int node) {
            policies_[node] = std::make_unique<BGP>();
        }

        void ASN_to_policy_if_absent(int node) {
            if (!policies_.count(node))
                policies_[node] = std::make_unique<BGP>();
        }

        void ASN_to_rov_policy(int node) { /* Assigns an ROV-enabled policy to the given node */
            policies_[node] = std::make_unique<ROV>();
        }

        BGP* get_bgp(int asn) { /* Returns the BGP policy for a given ASN, or nullptr if none assigned */
            auto it = asn_to_index.find(asn);
            if (it == asn_to_index.end()) return nullptr;
            auto pit = policies_.find(it->second);
            if (pit == policies_.end()) return nullptr;
            return dynamic_cast<BGP*>(pit->second.get());
        }

        const BGP* get_bgp(int asn) const { /* Const version for read-only access */
            auto it = asn_to_index.find(asn);
            if (it == asn_to_index.end()) return nullptr;
            auto pit = policies_.find(it->second);
            if (pit == policies_.end()) return nullptr;
            return dynamic_cast<const BGP*>(pit->second.get());
        }

        std::unordered_map<int,int> asn_to_index; /* Returns index from ASNode */
        std::vector<int> index_to_asn;             /* Return ASNode from index */

        std::vector<std::vector<int>> compute_rank() {
            int n = providers_.size();
            std::vector<int> rank_of(n, 0);
            /* remaining_customers[i] tracks how many of i's customers have not yet been ranked;
               a node is ready to be ranked only once all its customers have a rank, ensuring
               rank[provider] > rank[customer] for every provider-customer pair. */
            std::vector<int> remaining_customers(n);
            for (int i = 0; i < n; i++)
                remaining_customers[i] = (int)customers_[i].size();

            std::queue<int> q;
            for (int i = 0; i < n; i++)
                if (remaining_customers[i] == 0) q.push(i);

            while (!q.empty()) {
                int cur = q.front(); q.pop();
                for (int prov : providers_[cur]) {
                    if (rank_of[prov] < rank_of[cur] + 1)
                        rank_of[prov] = rank_of[cur] + 1;
                    if (--remaining_customers[prov] == 0) q.push(prov);
                }
            }

            int max_rank = *std::max_element(rank_of.begin(), rank_of.end());
            std::vector<std::vector<int>> ranks(max_rank + 1);
            for (int i = 0; i < n; i++) ranks[rank_of[i]].push_back(i);
            return ranks;
        }
};
