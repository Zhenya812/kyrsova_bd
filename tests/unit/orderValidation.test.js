import { AppError } from "../../src/utils/errors.js";
import { validateOrderShape } from "../../src/utils/orderValidation.js";

describe("validateOrderShape", () => {
  test("accepts delivery with online card and combines duplicate product lines", () => {
    const items=validateOrderShape({channel:"online",fulfillment:"delivery",paymentMethod:"online_card",items:[{productId:4,quantity:2},{productId:4,quantity:1}]});
    expect([...items.entries()]).toEqual([["4",3]]);
  });
  test("rejects a store pickup combination", () => {
    expect(()=>validateOrderShape({channel:"store",fulfillment:"pickup",paymentMethod:"cash",items:[{productId:1,quantity:1}]})).toThrow(AppError);
  });
  test("rejects cash on delivery", () => {
    expect(()=>validateOrderShape({channel:"online",fulfillment:"delivery",paymentMethod:"cash",items:[{productId:1,quantity:1}]})).toThrow("Недопустимий спосіб оплати");
  });
  test("rejects empty order and fractional quantities", () => {
    expect(()=>validateOrderShape({channel:"online",fulfillment:"pickup",paymentMethod:"online_card",items:[]})).toThrow("Замовлення має містити товари");
    expect(()=>validateOrderShape({channel:"online",fulfillment:"pickup",paymentMethod:"online_card",items:[{productId:1,quantity:1.5}]})).toThrow("додатним цілим числом");
  });
  test("accepts physical in-store payment with terminal", () => {
    expect(validateOrderShape({channel:"store",fulfillment:"in_store",paymentMethod:"card_terminal",items:[{productId:"9",quantity:"2"}]}).get("9")).toBe(2);
  });
});

