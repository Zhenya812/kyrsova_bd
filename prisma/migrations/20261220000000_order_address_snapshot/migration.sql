ALTER TABLE orders
  ADD COLUMN shipping_city varchar(100),
  ADD COLUMN shipping_street varchar(150),
  ADD COLUMN shipping_building varchar(30),
  ADD COLUMN shipping_apartment varchar(30),
  ADD COLUMN shipping_postal_code varchar(20);

UPDATE orders o
SET shipping_city = a.city,
    shipping_street = a.street,
    shipping_building = a.building,
    shipping_apartment = a.apartment,
    shipping_postal_code = a.postal_code
FROM customer_addresses a
WHERE o.fulfillment = 'delivery'
  AND o.address_id = a.id;
