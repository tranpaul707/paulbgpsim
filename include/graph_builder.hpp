#pragma once
#include "as_graph.hpp"
#include <string>
#include <vector>

ASGraph buildGraph(const std::string& filepath);
bool detectProviderCustomerCycle(const ASGraph& g);
void load_announcements(ASGraph& g, const std::string& filepath);
void load_rov_asns(ASGraph& g, const std::string& filepath);
