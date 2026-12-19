ALTER TABLE order_items
  ADD COLUMN product_name varchar(180);

UPDATE order_items oi
SET product_name = p.name
FROM products p
WHERE p.id = oi.product_id;

ALTER TABLE order_items
  ALTER COLUMN product_name SET NOT NULL;
