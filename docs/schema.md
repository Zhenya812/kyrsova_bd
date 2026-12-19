# Схема даних

Схема має 18 таблиць, визначених у `prisma/schema.prisma` і міграціях `prisma/migrations/`. Початкова структура задається `20261219000000_init`; наступні міграції додають знімок адреси доставки та назви товару в рядку замовлення. PK — первинний ключ, FK — зовнішній ключ. Усі гроші зберігаються як `NUMERIC(12,2)`, моменти часу — `TIMESTAMPTZ`.

| Таблиця | Призначення та ключові зв'язки |
|---|---|
| `customers` | Обліковий запис покупця, унікальний email, хеш пароля, soft delete через `deleted_at`. |
| `customer_addresses` | Адреси покупця (FK customers); частковий unique index забезпечує одну адресу за замовчуванням. |
| `employees` | Працівники, роль enum та закріплена локація (FK store_locations). |
| `animal_types` | Довідник видів тварин. |
| `categories` | Дерево категорій через nullable self-FK `parent_id`. |
| `brands` | Довідник брендів. |
| `products` | Каталог: SKU, категорія, бренд, ціна, активність. CHECK ціни не від'ємні. |
| `product_animal_types` | Зв'язок M:N товарів і видів тварин. Складений PK. |
| `suppliers` | Постачальники. |
| `product_suppliers` | Зв'язок M:N товарів і постачальників із зовнішнім SKU. Складений PK. |
| `store_locations` | Три магазини та центральний склад; enum типу локації. |
| `inventory` | Фактичний і зарезервований залишок для пари локація-товар. Складений PK та CHECK `0 <= reserved <= on_hand`. |
| `stock_movements` | Незмінний журнал приймання, трансферу, продажу, повернення й коригування. |
| `promo_codes` | Фіксована сума знижки, період, мінімальна сума й ліміт використання. CHECK меж. |
| `orders` | Канал, спосіб отримання, локація відвантаження, суми, статус, покупець і працівники. CHECK узгоджує канал/отримання. |
| `order_items` | Позиції замовлення зі знімком ціни на момент покупки. Унікальна пара order/product. |
| `payments` | Незалежні спроби оплати, щоб зберігати невдалу і наступну успішну. Банківські реквізити не зберігаються. |
| `reviews` | Оцінка 1–5 до придбаної позиції; `order_item_id` unique забороняє дубль. |

## Зв'язки

```mermaid
erDiagram
  CUSTOMERS ||--o{ CUSTOMER_ADDRESSES : owns
  CUSTOMERS ||--o{ ORDERS : places
  STORE_LOCATIONS ||--o{ EMPLOYEES : assigns
  STORE_LOCATIONS ||--o{ INVENTORY : holds
  PRODUCTS ||--o{ INVENTORY : stocked
  CATEGORIES ||--o{ PRODUCTS : classifies
  BRANDS ||--o{ PRODUCTS : brands
  PRODUCTS ||--o{ ORDER_ITEMS : sold_as
  ORDERS ||--|{ ORDER_ITEMS : contains
  ORDERS ||--o{ PAYMENTS : attempts
  ORDERS ||--o| PROMO_CODES : uses
  CUSTOMERS ||--o{ REVIEWS : writes
  ORDER_ITEMS ||--o| REVIEWS : reviewed
  PRODUCTS ||--o{ REVIEWS : receives
  PRODUCTS ||--o{ STOCK_MOVEMENTS : tracks
  STORE_LOCATIONS ||--o{ STOCK_MOVEMENTS : records
  PRODUCTS }o--o{ ANIMAL_TYPES : suitable_for
  PRODUCTS }o--o{ SUPPLIERS : supplied_by
```

## Нормалізація та обмеження

Опис бренду, категории, вида тварин, постачальника і місця продажу зберігається окремо, а M:N зв'язки винесені у власні таблиці. Це усуває дублювання довідникових атрибутів (3НФ). `order_items.unit_price` навмисно зберігає ціну на дату покупки, а не копіює поточну ціну продукту. Додаткові індекси прискорюють каталог за категорією, перелік замовлень покупця/статусу, пошук інвентарю за товаром, платежів за замовленням і звітів за товаром/датою.

БД гарантує типи enum, PK/FK, унікальність email/SKU/коду, позитивні кількості й межі знижок/оцінок. Частковий індекс адрес підтримує тільки одну адресу за замовчуванням на покупця.
## Повний довідник полів

Типи наведені у термінах PostgreSQL. `NULL` означає необов’язкове поле; `PK`, `FK`, `UQ` позначають ключі та унікальність. `DEFAULT` — значення за замовчуванням. Автоматичні лічильники `BIGSERIAL`/`SERIAL` є первинними ключами.

| Таблиця | Поля, типи та обмеження |
|---|---|
| `customers` | `id BIGSERIAL PK`; `first_name VARCHAR(80) NOT NULL`; `last_name VARCHAR(80) NOT NULL`; `email VARCHAR(255) NOT NULL UQ`; `phone VARCHAR(30) NULL`; `password_hash VARCHAR(255) NOT NULL`; `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`; `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`; `deleted_at TIMESTAMPTZ NULL`. |
| `customer_addresses` | `id BIGSERIAL PK`; `customer_id BIGINT NOT NULL FK → customers.id ON DELETE CASCADE`; `city VARCHAR(100) NOT NULL`; `street VARCHAR(150) NOT NULL`; `building VARCHAR(30) NOT NULL`; `apartment VARCHAR(30) NULL`; `postal_code VARCHAR(20) NOT NULL`; `is_default BOOLEAN NOT NULL DEFAULT false`. Індекс `customer_id`; частковий унікальний індекс дозволяє одну адресу за замовчуванням на покупця. |
| `employees` | `id BIGSERIAL PK`; `location_id BIGINT NOT NULL FK → store_locations.id`; `first_name VARCHAR(80) NOT NULL`; `last_name VARCHAR(80) NOT NULL`; `email VARCHAR(255) NOT NULL UQ`; `password_hash VARCHAR(255) NOT NULL`; `role EmployeeRole NOT NULL`; `is_active BOOLEAN NOT NULL DEFAULT true`; `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`; `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Індекс `(location_id, role)`. |
| `animal_types` | `id SERIAL PK`; `name VARCHAR(80) NOT NULL UQ`. |
| `categories` | `id BIGSERIAL PK`; `parent_id BIGINT NULL FK → categories.id ON DELETE SET NULL`; `name VARCHAR(120) NOT NULL`; `description TEXT NULL`; унікальна пара `(parent_id, name)`. |
| `brands` | `id BIGSERIAL PK`; `name VARCHAR(120) NOT NULL UQ`; `description TEXT NULL`. |
| `products` | `id BIGSERIAL PK`; `category_id BIGINT NOT NULL FK → categories.id`; `brand_id BIGINT NOT NULL FK → brands.id`; `sku VARCHAR(40) NOT NULL UQ`; `name VARCHAR(180) NOT NULL`; `description TEXT NULL`; `price NUMERIC(12,2) NOT NULL CHECK price >= 0`; `is_active BOOLEAN NOT NULL DEFAULT true`; `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`; `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Індекси `(category_id,is_active)`, `name`. |
| `product_animal_types` | `product_id BIGINT NOT NULL FK → products.id ON DELETE CASCADE`; `animal_type_id INTEGER NOT NULL FK → animal_types.id ON DELETE CASCADE`; складений `PK(product_id, animal_type_id)`. |
| `suppliers` | `id BIGSERIAL PK`; `name VARCHAR(160) NOT NULL UQ`; `email VARCHAR(255) NULL`; `phone VARCHAR(30) NULL`. |
| `product_suppliers` | `product_id BIGINT NOT NULL FK → products.id ON DELETE CASCADE`; `supplier_id BIGINT NOT NULL FK → suppliers.id ON DELETE CASCADE`; `supplier_sku VARCHAR(60) NULL`; складений `PK(product_id, supplier_id)`. |
| `store_locations` | `id BIGSERIAL PK`; `name VARCHAR(120) NOT NULL`; `type LocationType NOT NULL`; `city VARCHAR(100) NOT NULL`; `address VARCHAR(200) NOT NULL`; `is_active BOOLEAN NOT NULL DEFAULT true`; `UQ(name,type)`. |
| `inventory` | `location_id BIGINT NOT NULL FK → store_locations.id ON DELETE CASCADE`; `product_id BIGINT NOT NULL FK → products.id ON DELETE CASCADE`; `quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK >= 0`; `quantity_reserved INTEGER NOT NULL DEFAULT 0 CHECK 0 <= reserved <= on_hand`; `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`; складений `PK(location_id,product_id)`. Індекс `product_id`. |
| `stock_movements` | `id BIGSERIAL PK`; `location_id BIGINT NOT NULL FK → store_locations.id`; `product_id BIGINT NOT NULL FK → products.id`; `employee_id BIGINT NULL FK → employees.id ON DELETE SET NULL`; `supplier_id BIGINT NULL FK → suppliers.id ON DELETE SET NULL`; `type MovementType NOT NULL`; `quantity INTEGER NOT NULL CHECK <> 0`; `related_location_id BIGINT NULL FK → store_locations.id ON DELETE SET NULL`; `reference VARCHAR(100) NULL`; `note TEXT NULL`; `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Індекс `(product_id,created_at)`. |
| `promo_codes` | `id BIGSERIAL PK`; `code VARCHAR(40) NOT NULL UQ`; `discount_amount NUMERIC(12,2) NOT NULL CHECK > 0`; `minimum_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK >= 0`; `usage_limit INTEGER NULL CHECK >= 0`; `used_count INTEGER NOT NULL DEFAULT 0 CHECK >= 0`; `starts_at TIMESTAMPTZ NOT NULL`; `expires_at TIMESTAMPTZ NULL`; `is_active BOOLEAN NOT NULL DEFAULT true`; CHECK `expires_at IS NULL OR expires_at > starts_at`. |
| `orders` | `id BIGSERIAL PK`; `customer_id BIGINT NULL FK → customers.id ON DELETE SET NULL`; `location_id BIGINT NOT NULL FK → store_locations.id`; `address_id BIGINT NULL FK → customer_addresses.id ON DELETE SET NULL` (посилання для простежуваності); `shipping_city VARCHAR(100) NULL`; `shipping_street VARCHAR(150) NULL`; `shipping_building VARCHAR(30) NULL`; `shipping_apartment VARCHAR(30) NULL`; `shipping_postal_code VARCHAR(20) NULL`; `promo_code_id BIGINT NULL FK → promo_codes.id ON DELETE SET NULL`; `created_by_employee_id BIGINT NULL FK → employees.id ON DELETE SET NULL`; `completed_by_employee_id BIGINT NULL FK → employees.id ON DELETE SET NULL`; `channel SalesChannel NOT NULL`; `fulfillment FulfillmentMethod NOT NULL`; `status OrderStatus NOT NULL DEFAULT pending`; `subtotal NUMERIC(12,2) NOT NULL CHECK >= 0`; `discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK >= 0`; `total_amount NUMERIC(12,2) NOT NULL CHECK total = subtotal - discount`; `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`; `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`. CHECK узгоджує канал/отримання; сервіс вимагає й копіює адресу під час створення доставки. Індекси `(customer_id,created_at)`, `(status,created_at)`. |
| `order_items` | `id BIGSERIAL PK`; `order_id BIGINT NOT NULL FK → orders.id ON DELETE CASCADE`; `product_id BIGINT NOT NULL FK → products.id`; `product_name VARCHAR(180) NOT NULL` (назва на момент покупки); `quantity INTEGER NOT NULL CHECK > 0`; `unit_price NUMERIC(12,2) NOT NULL CHECK >= 0`; `line_total NUMERIC(12,2) NOT NULL CHECK = quantity * unit_price`; `UQ(order_id,product_id)`. |
| `payments` | `id BIGSERIAL PK`; `order_id BIGINT NOT NULL FK → orders.id ON DELETE CASCADE`; `method PaymentMethod NOT NULL`; `status PaymentStatus NOT NULL DEFAULT pending`; `amount NUMERIC(12,2) NOT NULL CHECK >= 0`; `provider_reference VARCHAR(120) NULL`; `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`; `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Індекс `(order_id,status)`. |
| `reviews` | `id BIGSERIAL PK`; `customer_id BIGINT NOT NULL FK → customers.id ON DELETE CASCADE`; `order_item_id BIGINT NOT NULL UQ FK → order_items.id ON DELETE CASCADE`; `product_id BIGINT NOT NULL FK → products.id ON DELETE CASCADE`; `rating INTEGER NOT NULL CHECK 1..5`; `comment TEXT NULL`; `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Індекс `(product_id,created_at)`. У моделі й міграції `updated_at` для відгуку немає. |

`Order.shipping_*` — незалежний знімок адреси, скопійований під час оформлення. Тому зміна чи видалення адреси покупця не змінює нові історичні реквізити доставки; `address_id` лишається лише довідковим FK. Міграція також заповнює знімок для старих замовлень, якщо пов’язаний запис адреси ще існує. `OrderItem.product_name` і `unit_price` зберігають назву та ціну на момент покупки; міграція заповнює назву для наявних рядків із поточного каталогу.
