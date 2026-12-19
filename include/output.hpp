#pragma once
#include "as_graph.hpp"
#include <string>

void write_ribs_csv(const ASGraph& g, const std::string& filepath); /* Writes all local RIBs to a CSV file in asn,prefix,as_path format */
