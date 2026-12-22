package com.kirana.inventory.controller;

import com.kirana.inventory.dto.DashboardSummary;
import com.kirana.inventory.dto.BulkImportResponse;
import com.kirana.inventory.dto.BarcodeProductResponse;
import com.kirana.inventory.dto.BarcodeRequest;
import com.kirana.inventory.dto.ProductResponse;
import com.kirana.inventory.dto.StockDeductionBatchRequest;
import com.kirana.inventory.model.Product;
import com.kirana.inventory.service.ProductService;
import jakarta.validation.Valid;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.util.List;

@RestController
@RequestMapping("/api")
@CrossOrigin(origins = {"http://localhost:4200", "https://backend-kirana-bazar-main.vercel.app"})
public class ProductController {

    private final ProductService productService;

    public ProductController(ProductService productService) {
        this.productService = productService;
    }

    @GetMapping("/products")
    public List<ProductResponse> getAllProducts(Authentication authentication) {
        return productService.getAllProducts().stream()
                .map(product -> productResponse(product, canViewPurchasePrice(authentication)))
                .toList();
    }

    @GetMapping("/products/barcode/{code}")
    public BarcodeProductResponse getProductByBarcode(@PathVariable String code) {
        Product product = productService.getProductByBarcode(code);
        return barcodeResponse(product);
    }

    @PutMapping("/products/{id}/barcode")
    public BarcodeProductResponse assignBarcode(@PathVariable Long id, @Valid @RequestBody BarcodeRequest request) {
        return barcodeResponse(productService.assignBarcode(id, request.barcode()));
    }

    @DeleteMapping("/products/{id}/barcode")
    public ResponseEntity<Void> clearBarcode(@PathVariable Long id) {
        productService.clearBarcode(id);
        return ResponseEntity.noContent().build();
    }

    @GetMapping(value = "/products/export", produces = "text/csv")
    public ResponseEntity<byte[]> exportProducts(Authentication authentication) {
        byte[] csv = ("\uFEFF" + productService.exportProductsCsv(canViewPurchasePrice(authentication))).getBytes(StandardCharsets.UTF_8);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"kirana-inventory.csv\"")
                .contentType(new MediaType("text", "csv", StandardCharsets.UTF_8))
                .body(csv);
    }

    @GetMapping("/products/low-stock")
    public List<ProductResponse> getLowStockProducts(Authentication authentication) {
        return productService.getLowStockProducts().stream()
                .map(product -> productResponse(product, canViewPurchasePrice(authentication)))
                .toList();
    }

    @GetMapping("/dashboard/summary")
    public DashboardSummary getDashboardSummary() {
        return productService.getDashboardSummary();
    }

    @PostMapping("/products")
    public ResponseEntity<ProductResponse> createProduct(@Valid @RequestBody Product product, Authentication authentication) {
        Product savedProduct = productService.createProduct(product);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(productResponse(savedProduct, canViewPurchasePrice(authentication)));
    }

    @PostMapping("/products/import")
    public ResponseEntity<BulkImportResponse> importProducts(@RequestParam("file") MultipartFile file) {
        try {
            int importedCount = productService.importProducts(file);
            return ResponseEntity.status(HttpStatus.CREATED).body(new BulkImportResponse(importedCount));
        } catch (IllegalArgumentException exception) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, exception.getMessage(), exception);
        }
    }

    @PutMapping("/products/{id}")
    public ResponseEntity<ProductResponse> updateProduct(@PathVariable Long id, @Valid @RequestBody Product product, Authentication authentication) {
        Product updatedProduct = productService.updateProduct(id, product, canViewPurchasePrice(authentication));
        return ResponseEntity.ok(productResponse(updatedProduct, canViewPurchasePrice(authentication)));
    }

    @PostMapping("/checkout/stock-deductions")
    public ResponseEntity<Void> deductCheckoutStock(@Valid @RequestBody StockDeductionBatchRequest request) {
        productService.deductStocks(request.items());
        return ResponseEntity.noContent().build();
    }

    @DeleteMapping("/products/{id}")
    public ResponseEntity<Void> deleteProduct(@PathVariable Long id) {
        productService.deleteProduct(id);
        return ResponseEntity.noContent().build();
    }

    private BarcodeProductResponse barcodeResponse(Product product) {
        return new BarcodeProductResponse(
                product.getId(),
                product.getName(),
                product.getMrp(),
                product.getCurrentStock(),
                Boolean.TRUE.equals(product.getIsLooseItem()) ? "Kg" : "units",
                product.getBarcode()
        );
    }

    private ProductResponse productResponse(Product product, boolean includePurchasePrice) {
        return new ProductResponse(
                product.getId(),
                product.getName(),
                product.getBrand(),
                product.getCategory(),
                product.getBarcode(),
                product.getCurrentStock(),
                product.getMinStockAlert(),
                product.getIsLooseItem(),
                includePurchasePrice ? product.getPurchasePrice() : null,
                product.getMrp()
        );
    }

    private boolean canViewPurchasePrice(Authentication authentication) {
        return authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_ADMIN".equals(authority.getAuthority()));
    }
}
