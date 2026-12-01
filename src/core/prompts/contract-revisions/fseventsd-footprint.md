INF-8106 part 1 adds a typed wake when macOS reports an fseventsd footprint over 1 GB, once per computer and daemon instance.
The memory-pressure wake carries this measured footprint separately from process resident memory.
