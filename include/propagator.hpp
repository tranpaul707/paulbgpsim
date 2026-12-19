#pragma once
#include "as_graph.hpp"
#include <vector>

void assign_rov_policies(ASGraph& g, const std::vector<int>& rov_asns); /* Marks the given ASNs as ROV-enabled */
void propagate(ASGraph& g);
