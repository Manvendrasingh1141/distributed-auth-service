import express from 'express';
import productController from "../controllers/products/product.controllers.js";
const productRouter = express.Router();

productRouter.get('/', productController.getAllProducts);
export default productRouter;
