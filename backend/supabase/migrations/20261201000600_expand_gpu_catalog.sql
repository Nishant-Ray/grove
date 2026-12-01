-- Desktop card specifications. Base prices are Grove estimates in USD per hour.
insert into public.gpu_rates (gpu_model, label, vram_gb, power_kw, base_rate_usd_hr) values
    ('rtx-5050',       'NVIDIA RTX 5050',          8, 0.130, 0.0800),
    ('rtx-5060',       'NVIDIA RTX 5060',          8, 0.145, 0.1000),
    ('rtx-5060-ti-8',  'NVIDIA RTX 5060 Ti 8 GB',  8, 0.180, 0.1200),
    ('rtx-5060-ti-16', 'NVIDIA RTX 5060 Ti 16 GB',16, 0.180, 0.1400),
    ('rtx-5070',       'NVIDIA RTX 5070',         12, 0.250, 0.1600),
    ('rtx-5070-ti',    'NVIDIA RTX 5070 Ti',      16, 0.300, 0.2000),
    ('rtx-5080',       'NVIDIA RTX 5080',         16, 0.360, 0.2700),
    ('rtx-5090',       'NVIDIA RTX 5090',         32, 0.575, 0.4500),
    ('rx-7900-xtx',   'AMD Radeon RX 7900 XTX',   24, 0.355, 0.2000),
    ('rx-9070',       'AMD Radeon RX 9070',      16, 0.220, 0.1500),
    ('rx-9070-xt',    'AMD Radeon RX 9070 XT',   16, 0.304, 0.1800),
    ('arc-b570',      'Intel Arc B570',          10, 0.150, 0.0800),
    ('arc-b580',      'Intel Arc B580',          12, 0.190, 0.1000);
