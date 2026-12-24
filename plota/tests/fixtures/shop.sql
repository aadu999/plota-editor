-- E-commerce schema (PostgreSQL)
CREATE TABLE customers (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email         text NOT NULL UNIQUE,
    full_name     text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE addresses (
    id           uuid PRIMARY KEY,
    customer_id  uuid NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    line1        varchar(200) NOT NULL,
    city         varchar(80),
    country      char(2) NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id                   uuid PRIMARY KEY,
    customer_id          uuid NOT NULL,
    shipping_address_id  uuid,
    status               text NOT NULL DEFAULT 'pending',
    total_cents          integer NOT NULL CHECK (total_cents >= 0),
    placed_at            timestamptz NOT NULL,
    CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id),
    CONSTRAINT fk_orders_address  FOREIGN KEY (shipping_address_id) REFERENCES addresses (id)
);

CREATE TABLE products (
    id          uuid PRIMARY KEY,
    sku         text NOT NULL,
    name        text NOT NULL,
    price_cents integer NOT NULL,
    UNIQUE (sku)
);

CREATE TABLE order_items (
    id               uuid PRIMARY KEY,
    order_id         uuid NOT NULL,
    product_id       uuid NOT NULL,
    quantity         integer NOT NULL DEFAULT 1,
    unit_price_cents integer NOT NULL
);

ALTER TABLE ONLY order_items
    ADD CONSTRAINT order_items_order_fk FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE;
ALTER TABLE order_items
    ADD CONSTRAINT order_items_product_fk FOREIGN KEY (product_id) REFERENCES products(id);
