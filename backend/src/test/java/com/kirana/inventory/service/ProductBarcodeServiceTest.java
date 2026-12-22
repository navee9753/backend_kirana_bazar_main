package com.kirana.inventory.service;

import com.kirana.inventory.model.Product;
import com.kirana.inventory.repository.KhataRepository;
import com.kirana.inventory.repository.ProductRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ProductBarcodeServiceTest {

    private ProductRepository productRepository;
    private ProductService productService;
    private Product product;

    @BeforeEach
    void setUp() {
        productRepository = mock(ProductRepository.class);
        productService = new ProductService(productRepository, mock(KhataRepository.class));
        product = Product.builder()
                .id(7L)
                .name("Rice")
                .currentStock(5)
                .minStockAlert(1)
                .purchasePrice(new BigDecimal("20.00"))
                .mrp(new BigDecimal("25.00"))
                .build();
    }

    @Test
    void lookupFindsProductByBarcode() {
        product.setBarcode("12345");
        when(productRepository.findByBarcode("12345")).thenReturn(Optional.of(product));

        assertEquals(product, productService.getProductByBarcode("12345"));
    }

    @Test
    void assignTrimsAndSavesBarcode() {
        when(productRepository.findById(7L)).thenReturn(Optional.of(product));
        when(productRepository.findByBarcodeAndIdNot("12345", 7L)).thenReturn(Optional.empty());
        when(productRepository.save(any(Product.class))).thenAnswer(invocation -> invocation.getArgument(0));

        Product assigned = productService.assignBarcode(7L, " 12345 ");

        assertEquals("12345", assigned.getBarcode());
    }

    @Test
    void assignRejectsBarcodeAlreadyOwnedByAnotherProduct() {
        Product other = Product.builder().id(8L).name("Wheat").build();
        when(productRepository.findById(7L)).thenReturn(Optional.of(product));
        when(productRepository.findByBarcodeAndIdNot("12345", 7L)).thenReturn(Optional.of(other));

        ResponseStatusException exception = assertThrows(
                ResponseStatusException.class,
                () -> productService.assignBarcode(7L, "12345")
        );

        assertEquals(409, exception.getStatusCode().value());
        assertEquals("This barcode is already used by Wheat", exception.getReason());
    }

    @Test
    void clearRemovesBarcode() {
        product.setBarcode("12345");
        when(productRepository.findById(7L)).thenReturn(Optional.of(product));
        when(productRepository.save(any(Product.class))).thenAnswer(invocation -> invocation.getArgument(0));

        productService.clearBarcode(7L);

        assertNull(product.getBarcode());
        verify(productRepository).save(product);
    }
}