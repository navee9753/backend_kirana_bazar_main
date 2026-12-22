package com.kirana.inventory.dto;

import java.math.BigDecimal;

public record BarcodeProductResponse(
        Long id,
        String name,
        BigDecimal salePrice,
        BigDecimal stock,
        String unit,
        String barcode
) {
}