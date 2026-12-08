-- Source traceability and currency validation use the reverse sales-record lookup.
CREATE INDEX erp_sale_links_record ON erp_sale_links(sales_record_id,fact_id);
