# SQL-запити та звіти

Запити відповідають на бізнес-питання магазину. Вони використовують ті самі таблиці й стани, що й сервер. Грошова виручка — `orders.total_amount` для завершених замовлень (знижка вже врахована).

## Просте читання каталогу

```sql
SELECT p.id, p.sku, p.name, p.price, c.name AS category, b.name AS brand
FROM products p
JOIN categories c ON c.id=p.category_id
JOIN brands b ON b.id=p.brand_id
WHERE p.is_active=true AND p.category_id=$1
ORDER BY p.name
LIMIT $2 OFFSET $3;
```
Фільтр каталогу з приєднанням категорії та бренду; обмеження й зміщення задають сторінку результатів.

## Замовлення покупця

Реалізовано як `GET /api/customers/me/orders?limit=20&offset=0`. Маршрут використовує ID покупця з активного JWT, тому не приймає довільний `customerId` від клієнта.

```sql
SELECT o.id, o.status, o.fulfillment, o.total_amount, o.created_at,
       COUNT(oi.id)::int AS line_count,
       string_agg(oi.product_name, ', ' ORDER BY oi.id) AS purchased_products
FROM orders o LEFT JOIN order_items oi ON oi.order_id=o.id
WHERE o.customer_id=$1
GROUP BY o.id
ORDER BY o.created_at DESC LIMIT 20 OFFSET 0;
```
Повертає сторінку замовлень і кількість позицій.

## Топ товарів у кожній категорії

Бізнес-питання: які товари найчастіше купують у кожній категорії за вибраний період?

Фактичний endpoint: `GET /api/reports/top-products?from=2026-01-01&to=2027-01-01&minUnits=2`; `minUnits` за замовчуванням дорівнює 1.

```sql
WITH sales AS (
 SELECT p.id,p.name,p.category_id,
        SUM(oi.quantity)::int AS units_sold,
        SUM(oi.line_total)::numeric(12,2) AS sales_amount,
        ROW_NUMBER() OVER(PARTITION BY p.category_id
          ORDER BY SUM(oi.quantity) DESC,SUM(oi.line_total) DESC) AS category_rank
 FROM order_items oi
 JOIN orders o ON o.id=oi.order_id
 JOIN products p ON p.id=oi.product_id
 WHERE o.status='completed' AND o.created_at >= $1 AND o.created_at < $2
 GROUP BY p.id,p.name,p.category_id
 HAVING SUM(oi.quantity) >= $3
)
SELECT s.*,c.name AS category FROM sales s JOIN categories c ON c.id=s.category_id
WHERE category_rank<=3 ORDER BY category,category_rank;
```
CTE рахує продажі завершених замовлень за діапазон дат. `HAVING` відсікає товари з кількістю продажів нижче `minUnits` (параметр `$3`, за замовчуванням 1); віконна функція ранжує позиції в межах категорії.

Ілюстративний приклад результату:

| id | name | category | units_sold | sales_amount | category_rank |
|---:|---|---|---:|---:|---:|
| 18 | Демо товар 18 | Іграшки | 42 | 8 274.00 | 1 |
| 7 | Демо товар 07 | Іграшки | 31 | 5 611.00 | 2 |

Фактичний результат залежить від даних у БД та параметрів періоду.

## Дохід помісячно

Бізнес-питання: як змінюються кількість завершених замовлень і виручка по місяцях?

```sql
SELECT date_trunc('month',created_at)::date AS month,
       COUNT(*)::int AS order_count,
       SUM(total_amount)::numeric(12,2) AS revenue
FROM orders WHERE status='completed'
GROUP BY 1 ORDER BY 1;
```
Реалізовано в `GET /api/reports/monthly-revenue`.

Ілюстративний приклад результату:

| month | order_count | revenue |
|---|---:|---:|
| 2026-12-01 | 28 | 124 500.00 |

## Дохід за категоріями

Бізнес-питання: які категорії принесли найбільшу виручку за вибраний період?

```sql
SELECT c.name AS category,SUM(oi.quantity)::int AS units,
       SUM(oi.line_total)::numeric(12,2) AS gross_sales
FROM orders o JOIN order_items oi ON oi.order_id=o.id
JOIN products p ON p.id=oi.product_id JOIN categories c ON c.id=p.category_id
WHERE o.status='completed' AND o.created_at >= $1 AND o.created_at < $2
GROUP BY c.id,c.name HAVING SUM(oi.line_total)>1000
ORDER BY gross_sales DESC;
```
Дозволяє знайти категорії з продажами понад заданий поріг.

Ілюстративний приклад результату:

| category | units | gross_sales |
|---|---:|---:|
| Корм | 186 | 74 400.00 |
| Іграшки | 93 | 18 507.00 |

## Товари з малим залишком

Бізнес-питання: які товари в магазинах або на складі скоро закінчаться?

```sql
SELECT l.name AS location,p.sku,p.name,
       i.quantity_on_hand-i.quantity_reserved AS available
FROM inventory i JOIN store_locations l ON l.id=i.location_id
JOIN products p ON p.id=i.product_id
WHERE i.quantity_on_hand-i.quantity_reserved <= $1
ORDER BY available,l.name,p.name;
```
Порогове значення `$1` задає користувач звіту.

Ілюстративний приклад результату:

| location | sku | name | available |
|---|---|---|---:|
| Київ — Поділ | TAILS-018 | Демо товар 18 | 2 |

## Використання промокодів

Бізнес-питання: скільки разів використано промокоди та яку суму знижок вони надали?

```sql
SELECT p.code,p.used_count,p.usage_limit,COUNT(o.id)::int AS linked_orders,
       COALESCE(SUM(o.discount_amount),0)::numeric(12,2) AS discount_total
FROM promo_codes p LEFT JOIN orders o ON o.promo_code_id=p.id
GROUP BY p.id ORDER BY linked_orders DESC,p.code;
```
Показує ліміти та фактично пов'язані замовлення і знижки.

Ілюстративний приклад результату:

| code | used_count | usage_limit | linked_orders | discount_total |
|---|---:|---:|---:|---:|
| TAILS100 | 24 | 100 | 24 | 2 400.00 |

## Середній рейтинг

Бізнес-питання: які товари мають найвищий середній рейтинг і скільки отримали відгуків?

```sql
SELECT p.sku,p.name,COUNT(r.id)::int AS review_count,AVG(r.rating)::numeric(3,2) AS rating
FROM products p LEFT JOIN reviews r ON r.product_id=p.id
GROUP BY p.id ORDER BY rating DESC NULLS LAST,review_count DESC;
```
Включає товари без відгуків.

Ілюстративний приклад результату:

| sku | name | review_count | rating |
|---|---|---:|---:|
| TAILS-018 | Демо товар 18 | 12 | 4.75 |

## Продажі за фізичними магазинами

Бізнес-питання: як за кількістю замовлень і виручкою порівнюються фізичні магазини?

```sql
SELECT l.name,COUNT(DISTINCT o.id)::int AS orders,
       SUM(o.total_amount)::numeric(12,2) AS revenue
FROM orders o JOIN store_locations l ON l.id=o.location_id
WHERE o.channel='store' AND o.status='completed'
GROUP BY l.id,l.name ORDER BY revenue DESC;
```
Доставки зі складу не потрапляють у цей звіт.

Ілюстративний приклад результату:

| name | orders | revenue |
|---|---:|---:|
| Київ — Поділ | 64 | 93 280.00 |
| Львів — Центр | 51 | 76 441.00 |
